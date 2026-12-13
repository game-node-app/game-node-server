#!/usr/bin/env bash
# Seeds the staging MySQL from a consistent read-only snapshot of production.
# The dump is taken with --single-transaction, so production is never locked or written.
# The dump is loaded into a shadow schema and swapped in with one atomic RENAME TABLE,
# so the staging API keeps serving the previous data until the new one is complete.
# Staging is reachable from the internet, so secrets and personal data never go live there:
# SCHEMA_ONLY tables are dumped without rows, the rest is masked in the shadow schema, and the
# swap is refused if a check fails or a sensitive-looking column has not been reviewed here.
# Install: install -m755 seed-staging.sh /usr/local/bin/gamenode-seed-staging.sh
#          install -m644 gamenode-seed-staging.* /etc/systemd/system/
#          systemctl daemon-reload && systemctl enable --now gamenode-seed-staging.timer
set -euo pipefail

# Coolify resources: GameNode/gamenode-mysql and GameNode Staging/gamenode-staging-mysql.
PROD_DB=nmbgpcam1756en2hoddofevh
STAG_DB=hhci9u3lbkqxto1glx5zzyrp
HEALTH_URL=https://staging-api.gamenode.app/v1/health

# Tables whose rows never leave production.
SCHEMA_ONLY=(
    session verification jwks
    oauthAccessToken oauthRefreshToken oauthClientAssertion oauthConsent
    oauthClient oauthClientResource
    user_connection_credential psn_system_credential
    mcp_audit_log notification_outbox report
)

# Text columns that look sensitive (see SENSITIVE_PATTERN) and are handled: masked below,
# or harmless (ownerToken is a worker lease id). Add a column here only after deciding which.
SENSITIVE_PATTERN='token|secret|passw|email|encrypted|credential|private_?key|api_?key|ip_?address|user_?agent|stripe|phone|birth|sourceUser|accountId'
REVIEWED=(
    account.accountId account.accessToken account.refreshToken account.idToken account.password
    user.email user.stripeCustomerId
    subscription.stripeCustomerId subscription.stripeSubscriptionId subscription.stripeScheduleId
    supporter_subscription_start.stripeSubscriptionId
    user_connection.sourceUserId user_connection.sourceUsername
    player_connection_sync.sourceUserId player_game_sync.sourceUserId
    player_connection_sync.ownerToken player_game_sync.ownerToken
    igdb_catalog_state.ownerToken igdb_delta_state.ownerToken
)

log() { echo "$(date -Is) $*"; }

# Runs the SQL on stdin in the staging MySQL; extra arguments go to mysql.
staging_mysql() {
    docker exec -i "$STAG_DB" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --default-character-set=utf8mb4 "$@"' sh "$@"
}

# Dumps production gamenode; arguments are extra mysqldump options, then optional tables.
dump_production() {
    docker exec "$PROD_DB" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot \
        --single-transaction --quick --skip-lock-tables --no-tablespaces \
        --set-gtid-purged=OFF --default-character-set=utf8mb4 --skip-events "$@"' sh "$@"
}

DUMP=$(mktemp /var/tmp/gamenode-seed-XXXXXX.sql)
cleanup() {
    rm -f "$DUMP"
    # Holds unmasked rows if the run died before masking; empty after a successful swap.
    echo 'DROP DATABASE IF EXISTS gamenode_next;' | staging_mysql || log "could not drop gamenode_next"
}
trap cleanup EXIT
# Without these, systemctl stop or a timeout would skip the EXIT trap.
trap 'exit 143' TERM
trap 'exit 130' INT

log "dumping production gamenode to $DUMP"
ignore=()
for name in "${SCHEMA_ONLY[@]}"; do ignore+=("--ignore-table=gamenode.$name"); done
dump_production "${ignore[@]}" gamenode >"$DUMP"
# A complete dump ends with this marker; without it there is nothing safe to swap in.
tail -n 1 "$DUMP" | grep -q 'Dump completed' || { log "dump is truncated"; exit 1; }
# Fails if a listed table does not exist, so a renamed table cannot slip into the dump above.
dump_production --no-data gamenode "${SCHEMA_ONLY[@]}" >>"$DUMP"
tail -n 1 "$DUMP" | grep -q 'Dump completed' || { log "schema-only dump is truncated"; exit 1; }

tables=$(grep -c '^CREATE TABLE' "$DUMP" || true)
log "dump written: $(du -h "$DUMP" | cut -f1), $tables tables"
[ "$tables" -ge 150 ] || { log "dump looks incomplete"; exit 1; }

log "loading into shadow schema gamenode_next"
echo 'DROP DATABASE IF EXISTS gamenode_next; CREATE DATABASE gamenode_next CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci' | staging_mysql
staging_mysql gamenode_next <"$DUMP"
rm -f "$DUMP"

sql_list() { printf "'%s'," "$@" | sed 's/,$//'; }

unreviewed=$(staging_mysql -N <<SQL
SELECT CONCAT(table_name, '.', column_name) FROM information_schema.columns
WHERE table_schema = 'gamenode_next'
    AND data_type IN ('char','varchar','tinytext','text','mediumtext','longtext','json','binary','varbinary','tinyblob','blob','mediumblob','longblob')
    AND column_name REGEXP '$SENSITIVE_PATTERN'
    AND table_name NOT IN ($(sql_list "${SCHEMA_ONLY[@]}"))
    AND CONCAT(table_name, '.', column_name) NOT IN ($(sql_list "${REVIEWED[@]}"));
SQL
)
[ -z "$unreviewed" ] || { log "unreviewed sensitive columns, refusing to swap:" $unreviewed; exit 1; }

log "masking personal data"
staging_mysql gamenode_next <<'SQL'
START TRANSACTION;
-- Only admins keep their provider link, so the team can still sign in; provider tokens go for everyone.
DELETE FROM account WHERE userId NOT IN (SELECT id FROM user WHERE role = 'admin');
UPDATE account SET accessToken = NULL, refreshToken = NULL, idToken = NULL, password = NULL;
UPDATE user SET
    name = CONCAT('user-', LEFT(id, 8)),
    email = CONCAT(id, '@staging.invalid'),
    image = NULL, banReason = NULL, stripeCustomerId = NULL;
-- Stripe ids are unique or primary keys, so they become stable fakes.
UPDATE subscription SET
    stripeCustomerId = NULL, stripeScheduleId = NULL,
    stripeSubscriptionId = CONCAT('sub_staging_', LEFT(SHA2(stripeSubscriptionId, 256), 32));
UPDATE supporter_subscription_start SET
    stripeSubscriptionId = CONCAT('sub_staging_', LEFT(SHA2(stripeSubscriptionId, 256), 32));
UPDATE user_connection SET
    sourceUserId = CONCAT('staging-', id), sourceUsername = CONCAT('staging-', id);
UPDATE player_connection_sync SET sourceUserId = CONCAT('staging-', connectionId), ownerToken = NULL;
UPDATE player_game_sync SET sourceUserId = CONCAT('staging-', connectionId), ownerToken = NULL;
COMMIT;
SQL

# Verify instead of trusting the statements above: every count must be zero.
checks="SELECT 'user', COUNT(*) FROM user WHERE email NOT LIKE '%@staging.invalid' OR name <> CONCAT('user-', LEFT(id, 8)) OR COALESCE(image, banReason, stripeCustomerId) IS NOT NULL
UNION ALL SELECT 'account', COUNT(*) FROM account a LEFT JOIN user u ON u.id = a.userId WHERE COALESCE(a.accessToken, a.refreshToken, a.idToken, a.password) IS NOT NULL OR u.role IS NULL OR u.role <> 'admin'
UNION ALL SELECT 'subscription', COUNT(*) FROM subscription WHERE COALESCE(stripeCustomerId, stripeScheduleId) IS NOT NULL OR stripeSubscriptionId NOT LIKE 'sub_staging_%'
UNION ALL SELECT 'supporter_subscription_start', COUNT(*) FROM supporter_subscription_start WHERE stripeSubscriptionId NOT LIKE 'sub_staging_%'
UNION ALL SELECT 'user_connection', COUNT(*) FROM user_connection WHERE sourceUserId NOT LIKE 'staging-%' OR sourceUsername NOT LIKE 'staging-%'
UNION ALL SELECT 'player_connection_sync', COUNT(*) FROM player_connection_sync WHERE sourceUserId NOT LIKE 'staging-%'
UNION ALL SELECT 'player_game_sync', COUNT(*) FROM player_game_sync WHERE sourceUserId NOT LIKE 'staging-%'"
for name in "${SCHEMA_ONLY[@]}"; do checks+=" UNION ALL SELECT '$name', COUNT(*) FROM \`$name\`"; done
counts=$(staging_mysql -N gamenode_next <<<"$checks")
[ "$(wc -l <<<"$counts")" -eq $((7 + ${#SCHEMA_ONLY[@]})) ] || { log "masking checks did not all run"; exit 1; }
leaks=$(awk '$2 != 0' <<<"$counts")
[ -z "$leaks" ] || { log "unmasked rows, refusing to swap:" $leaks; exit 1; }
log "masking verified"

table_list() {
    docker exec "$STAG_DB" sh -c "mysql -uroot -p\"\$MYSQL_ROOT_PASSWORD\" -N -e \
        'SET SESSION group_concat_max_len=10000000; SELECT group_concat(table_name ORDER BY table_name) FROM information_schema.tables WHERE table_schema=\"$1\"'"
}

live=$(table_list gamenode)
next=$(table_list gamenode_next)
[ -n "$next" ] || { log "shadow schema is empty"; exit 1; }
# Swapping would leave behind tables the dump no longer has, so require the same set.
[ "$live" = "$next" ] || { log "staging schema differs from the dump; refusing to swap"; exit 1; }

clauses=""
IFS=',' read -r -a names <<<"$next"
for name in "${names[@]}"; do
    clauses+="\`gamenode\`.\`$name\` TO \`gamenode_old\`.\`$name\`, \`gamenode_next\`.\`$name\` TO \`gamenode\`.\`$name\`, "
done
clauses=${clauses%, }

# One statement, so readers see either the whole old schema or the whole new one.
log "swapping $tables tables into gamenode"
printf 'SET SESSION lock_wait_timeout=300;\nSET FOREIGN_KEY_CHECKS=0;\nDROP DATABASE IF EXISTS gamenode_old;\nCREATE DATABASE gamenode_old;\nRENAME TABLE %s;\nDROP DATABASE gamenode_old;\n' "$clauses" \
    | docker exec -i "$STAG_DB" sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD"'

loaded=$(docker exec "$STAG_DB" sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N -e "SELECT count(*) FROM information_schema.tables WHERE table_schema=\"gamenode\" AND table_type=\"BASE TABLE\""')
log "staging now has $loaded tables"
[ "$loaded" = "$tables" ] || { log "table count mismatch"; exit 1; }

for _ in $(seq 1 60); do
    code=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$HEALTH_URL" || true)
    if [ "$code" = 200 ]; then
        log "staging api is healthy"
        exit 0
    fi
    sleep 5
done
log "staging api did not become healthy (last status $code)"
exit 1

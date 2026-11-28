# Spec Delta

## Purpose

Lets a signed-in user's AI assistant follow and act on GameNode's progression features: the Adventurers Guild, Daily results, Awards, Recap goals and achievements, with the same rules, rewards and side effects as the website.

## ADDED Requirements

### Requirement: Guild read tools
With `play:read`, `get_guild_overview` SHALL return the acting user's guild access, rank, seals, active contracts and unseen board state. `get_guild_board`, `list_guild_contracts`, `get_guild_rewards`, `get_guild_emporium`, `get_guild_passport`, `list_guild_chains` and `list_guild_bounties` SHALL return the same data as the matching `/v1/guild` routes. Quest text SHALL be presented as data, not instructions.

#### Scenario: User without guild access
- **WHEN** a user who has not unlocked the guild calls `get_guild_board`
- **THEN** the tool returns the same access refusal as the website and the access requirements from `get_guild_overview`

### Requirement: Guild contract tool
With `play:write`, `guild_contract` SHALL accept an `action` (`accept`, `claim`, `abandon`, `extend`) and the board entry or contract id, and apply it as the matching `/v1/guild/contracts` route does, including slot limits, seals and rewards. `abandon` SHALL be annotated destructive.

#### Scenario: Claim a finished contract
- **WHEN** `guild_contract` is called with `action: "claim"` for a contract whose objective is met
- **THEN** the contract is claimed, XP and rewards are granted as on the website, and the result lists them

#### Scenario: Accept beyond slot limit
- **WHEN** `guild_contract` is called with `action: "accept"` while all contract slots are used
- **THEN** the tool returns the website's slot-limit error and no contract is created

### Requirement: Guild progression tools
With `play:write`, `reroll_guild_board_entry`, `mark_guild_board_seen`, `purchase_guild_item`, `activate_extra_slot_permit`, `claim_guild_passport_milestone`, `guild_chain` (`start`, `advance`), `claim_guild_bounty` and `update_guild_cosmetics` SHALL behave as the matching `/v1/guild` routes, including seal costs, reroll limits and idempotent claims.

#### Scenario: Purchase without enough seals
- **WHEN** `purchase_guild_item` is called for an item costing more seals than the user has
- **THEN** the tool returns the website's insufficient-seals error and no seals are spent

#### Scenario: Claim the same milestone twice
- **WHEN** `claim_guild_passport_milestone` is called again for an already claimed milestone
- **THEN** no reward is granted twice and the result states it was already claimed

### Requirement: Daily read tools
With `play:read`, `get_daily_status` SHALL return today's puzzle metadata and the acting user's progress without revealing the answer. `get_daily_results` and `get_daily_ranking` SHALL return the acting user's results and the daily and weekly rankings. Ranked daily play SHALL NOT be available over MCP.

#### Scenario: Answer not revealed
- **WHEN** `get_daily_status` is called before the user finished today's puzzle
- **THEN** the result contains no answer, hint content beyond what the user already unlocked, or answer game id

#### Scenario: No ranked play tool
- **WHEN** a client lists tools
- **THEN** no tool submits a guess for a ranked daily puzzle

### Requirement: Awards tools
With `play:read`, `get_awards_event` SHALL return the current or a given event with its categories, phase and results when published, and `get_my_awards_ballot` SHALL return the acting user's nominations and votes. With `play:write`, `nominate_for_award` and `vote_for_award` SHALL apply the same phase, eligibility and per-category limits as `/v1/awards`.

#### Scenario: Vote outside the voting phase
- **WHEN** `vote_for_award` is called while the event is in the nomination phase
- **THEN** the tool returns the website's phase error and no vote is stored

### Requirement: Recap tools
With `play:read`, `get_recap` SHALL return the acting user's recap status and data for a year when the edition is available. With `play:write`, `set_recap_goals` SHALL update the acting user's goals for a year as `PUT /v1/recap/goals/:year` does.

#### Scenario: Recap not yet available
- **WHEN** `get_recap` is called for a year whose edition is not open
- **THEN** the tool returns the website's not-available result

### Requirement: Achievement tools
With `play:read`, `list_achievements` SHALL return a user's obtained achievements and progress (default the acting user). With `play:write`, `set_featured_achievements` SHALL change the acting user's featured achievements and `redeem_achievement_code` SHALL redeem a code under the website's limit of 10 calls per 60 seconds.

#### Scenario: Invalid code
- **WHEN** `redeem_achievement_code` is called with a code that does not exist
- **THEN** the tool returns an error and no achievement is granted

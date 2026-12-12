/**
 * Runs pending TypeORM migrations. Replaces the typeorm CLI so the image needs no ts-node.
 */
import { AppDataSource } from "../data-source";

async function main() {
    const dataSource = await AppDataSource.initialize();
    try {
        if (!(await dataSource.showMigrations())) {
            console.log("No pending migrations.");
            return;
        }
        const executed = await dataSource.runMigrations({ transaction: "each" });
        for (const migration of executed) {
            console.log(`Migration ${migration.name} has been executed successfully.`);
        }
    } finally {
        await dataSource.destroy();
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});

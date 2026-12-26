/**
 * Runs `tsc -w` alongside `bun --watch dist/src/main.js` piped through `pino-pretty`
 * and tears down every child process on SIGINT/SIGTERM or unexpected exit so `tsc -w`
 * is never left orphaned consuming RAM/CPU after a dev session stops.
 */
import { spawn, type ChildProcess } from "node:child_process";

const inspect = process.argv.includes("--inspect");

const tsc = spawn(
    "bunx",
    ["tsc", "-w", "-p", "tsconfig.build.json", "--preserveWatchOutput"],
    { stdio: "inherit" },
);

const serverArgs = inspect
    ? ["--inspect", "--watch", "dist/src/main.js"]
    : ["--watch", "dist/src/main.js"];

const server = spawn("bun", serverArgs, {
    stdio: ["ignore", "pipe", "inherit"],
});

const pretty = spawn("bunx", ["pino-pretty"], {
    stdio: ["pipe", "inherit", "inherit"],
});

if (server.stdout && pretty.stdin) {
    server.stdout.pipe(pretty.stdin);
}

const children: ChildProcess[] = [tsc, server, pretty];
let stopping = false;

function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    for (const child of children) {
        if (child.exitCode === null && !child.killed) {
            child.kill("SIGTERM");
        }
    }
    const forceTimer = setTimeout(() => {
        for (const child of children) {
            if (child.exitCode === null) {
                child.kill("SIGKILL");
            }
        }
        process.exit(code);
    }, 1500);
    forceTimer.unref();

    let remaining = children.filter((c) => c.exitCode === null).length;
    if (remaining === 0) {
        process.exit(code);
    }
    for (const child of children) {
        if (child.exitCode === null) {
            child.once("exit", () => {
                remaining -= 1;
                if (remaining === 0) {
                    process.exit(code);
                }
            });
        }
    }
}

process.on("SIGINT", () => shutdown(130));
process.on("SIGTERM", () => shutdown(143));

for (const child of children) {
    child.once("exit", (code) => shutdown(code ?? 0));
}

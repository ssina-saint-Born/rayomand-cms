import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadEnv } from "../lib/env";
import { renderEnv } from "./deployment-env.mjs";

const KEYS = [
  "DEPLOY_RUNTIME_DOLLARS",
  "DEPLOY_RUNTIME_QUOTES",
  "DEPLOY_RUNTIME_SINGLE",
  "DEPLOY_RUNTIME_PRECEDENCE",
  "DEPLOY_RUNTIME_EMPTY",
] as const;

type Key = typeof KEYS[number];
const saved = new Map<Key, string | undefined>();

function isolateEnv(): () => void {
  for (const key of KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  return () => {
    for (const key of KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function withEnvFile(contents: string, run: (file: string) => void): void {
  const directory = mkdtempSync(path.join(tmpdir(), "rayomand-env-runtime-"));
  try {
    const file = path.join(directory, ".env");
    writeFileSync(file, contents, "utf8");
    run(file);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("deployment dotenv output round-trips through the runtime loader", () => {
  const restore = isolateEnv();
  try {
    const values = {
      DEPLOY_RUNTIME_DOLLARS: "postgresql://user:p$24@db/app?token=$HOME${TOKEN}",
      DEPLOY_RUNTIME_QUOTES: "synthetic # hash ' single \" double \\ path\\file",
      DEPLOY_RUNTIME_EMPTY: "",
    };
    withEnvFile(renderEnv("# retained comment\n", Object.entries(values)), (file) => {
      loadEnv(file);
      for (const [key, value] of Object.entries(values)) assert.equal(process.env[key], value, key);
    });
  } finally {
    restore();
  }
});

test("runtime loader decodes single-quoted dotenv values", () => {
  const restore = isolateEnv();
  try {
    withEnvFile("DEPLOY_RUNTIME_SINGLE='it\\'s \\\\ literal $HOME'\n", (file) => {
      loadEnv(file);
      assert.equal(process.env.DEPLOY_RUNTIME_SINGLE, "it's \\ literal $HOME");
    });
  } finally {
    restore();
  }
});

test("runtime loader preserves an existing environment value", () => {
  const restore = isolateEnv();
  try {
    process.env.DEPLOY_RUNTIME_PRECEDENCE = "from-shell";
    withEnvFile("DEPLOY_RUNTIME_PRECEDENCE=\"from-file\"\n", (file) => {
      loadEnv(file);
      assert.equal(process.env.DEPLOY_RUNTIME_PRECEDENCE, "from-shell");
    });
  } finally {
    restore();
  }
});

test("runtime loader ignores comments and invalid keys", () => {
  const restore = isolateEnv();
  try {
    withEnvFile("# comment\nINVALID-KEY=value\n  DEPLOY_RUNTIME_EMPTY = \"loaded\"\n", (file) => {
      loadEnv(file);
      assert.equal(process.env.DEPLOY_RUNTIME_EMPTY, "loaded");
      assert.equal(process.env["INVALID-KEY"], undefined);
    });
  } finally {
    restore();
  }
});

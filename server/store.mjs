import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

export const digest = value => createHash("sha256").update(value).digest("hex");
export const token = () => randomBytes(32).toString("base64url");

export function openStore(root) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(root, "transmit.db"));
    db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS invites (key TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS desktops (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, auth TEXT UNIQUE NOT NULL,
            qr TEXT UNIQUE, expires INTEGER
        );
        CREATE TABLE IF NOT EXISTS phones (
            id TEXT PRIMARY KEY, desktop TEXT NOT NULL, name TEXT NOT NULL,
            auth TEXT UNIQUE NOT NULL, code TEXT, expires INTEGER
        );
        CREATE TABLE IF NOT EXISTS files (
            id TEXT PRIMARY KEY, desktop TEXT NOT NULL, phone TEXT NOT NULL,
            sender TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL,
            phase TEXT NOT NULL, sha TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS outbox (
            id TEXT PRIMARY KEY, desktop TEXT NOT NULL, phone TEXT NOT NULL, name TEXT NOT NULL,
            size INTEGER NOT NULL, phase TEXT NOT NULL, sha TEXT, created INTEGER NOT NULL, expires INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS phone_inbox ON outbox(phone, phase);
        CREATE INDEX IF NOT EXISTS recipient ON files(desktop, phase);
    `);
    return db;
}

export function invite(db) {
    const code = token();
    db.prepare("INSERT INTO invites VALUES(?,?)").run(digest(code), Date.now() + 86400000);
    return code;
}

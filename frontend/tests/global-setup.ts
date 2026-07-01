/**
 * Playwright global setup.
 *
 *   1. Generate the fake audio fixture (16 kHz mono PCM @ ~3 s of tone) if
 *      missing.  Chromium streams this through getUserMedia() via the
 *      `--use-file-for-fake-audio-capture` flag in playwright.config.ts.
 *
 *   2. Mint a NextAuth-shaped session token for the test user and write it to
 *      `tests/.auth/storage.json` so every test starts authenticated.
 *
 *      We do NOT exchange real Google credentials.  Instead we forge a JWT
 *      with the same shape NextAuth issues, signed with `NEXTAUTH_SECRET`.
 *      This works because NextAuth verifies the cookie locally with the same
 *      secret — no external IDP round-trip needed.
 *
 *   3. Optionally: stub the backend's `/get-meetings` so first paint never
 *      blocks on the real API.  Most specs do that themselves via
 *      `page.route()` to keep tests independent.
 */
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { encode } from "next-auth/jwt";

const FAKE_AUDIO_PATH = path.resolve(__dirname, "fixtures/test_audio.wav");
const STORAGE_STATE_PATH = path.resolve(__dirname, ".auth/storage.json");

const TEST_USER_EMAIL = process.env.E2E_USER_EMAIL || "test@appointy.com";
const TEST_USER_NAME = process.env.E2E_USER_NAME || "Test User";
// Must match the NEXTAUTH_SECRET the dev server is started with (see the
// webServer.env block in playwright.config.ts) so the server can decode the
// cookie we mint here.
const NEXTAUTH_SECRET =
    process.env.NEXTAUTH_SECRET || "test-secret-do-not-use-in-prod";

async function ensureFakeAudio(): Promise<void> {
    if (existsSync(FAKE_AUDIO_PATH)) return;
    await fs.mkdir(path.dirname(FAKE_AUDIO_PATH), { recursive: true });
    // 3 seconds of 220 Hz sine @ 16 kHz mono 16-bit PCM
    const sampleRate = 16_000;
    const seconds = 3;
    const freq = 220;
    const amplitude = 0.4;
    const samples = sampleRate * seconds;
    const dataSize = samples * 2; // 16-bit
    const buffer = Buffer.alloc(44 + dataSize);
    // RIFF header
    buffer.write("RIFF", 0);
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write("WAVE", 8);
    buffer.write("fmt ", 12);
    buffer.writeUInt32LE(16, 16); // PCM chunk size
    buffer.writeUInt16LE(1, 20); // format = PCM
    buffer.writeUInt16LE(1, 22); // channels
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
    buffer.writeUInt16LE(2, 32); // block align
    buffer.writeUInt16LE(16, 34); // bits per sample
    buffer.write("data", 36);
    buffer.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < samples; i++) {
        const sample = Math.round(
            32_767 * amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate),
        );
        buffer.writeInt16LE(sample, 44 + i * 2);
    }
    await fs.writeFile(FAKE_AUDIO_PATH, buffer);
}

/**
 * Mint a REAL NextAuth (v4) session cookie so every test starts genuinely
 * authenticated — no per-spec `/api/auth/session` stubbing and no reliance on
 * the middleware test-bypass.
 *
 * NextAuth v4 stores the session as a JWE in `next-auth.session-token`,
 * encrypted with `NEXTAUTH_SECRET`. We produce the same value with
 * `encode({ token, secret })`; the dev server decodes it with the same secret
 * (so both must match — see playwright.config.ts webServer.env). The token
 * claims mirror what the app's `jwt` callback emits and the `session` callback
 * reads (email/name/picture/accessToken/idToken), so `useSession()` resolves
 * to the test user and the middleware `!!token` check passes.
 */
async function writeStorageState(): Promise<void> {
    await fs.mkdir(path.dirname(STORAGE_STATE_PATH), { recursive: true });

    const nowSec = Math.floor(Date.now() / 1000);
    const sessionToken = await encode({
        secret: NEXTAUTH_SECRET,
        maxAge: 3600,
        token: {
            email: TEST_USER_EMAIL,
            name: TEST_USER_NAME,
            picture: null,
            accessToken: "e2e-access-token",
            accessTokenExpires: (nowSec + 3600) * 1000,
            idToken: "e2e-id-token",
            calendarScopes: true,
            iat: nowSec,
            exp: nowSec + 3600,
            jti: crypto.randomUUID(),
        },
    });

    const storageState = {
        cookies: [
            {
                name: "next-auth.session-token",
                value: sessionToken,
                domain: "localhost",
                path: "/",
                expires: nowSec + 3600,
                httpOnly: true,
                secure: false,
                sameSite: "Lax" as const,
            },
        ],
        origins: [
            {
                origin: "http://localhost:3118",
                localStorage: [{ name: "e2e-user-email", value: TEST_USER_EMAIL }],
            },
        ],
    };
    await fs.writeFile(STORAGE_STATE_PATH, JSON.stringify(storageState, null, 2));
}

export default async function globalSetup() {
    await ensureFakeAudio();
    await writeStorageState();
}

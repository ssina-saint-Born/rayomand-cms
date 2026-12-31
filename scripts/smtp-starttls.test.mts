// Unit tests for the outbound SMTP client's reply buffering. Entirely local:
// a loopback net server on an ephemeral port stands in for a remote MTA.
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { SmtpSession } from "../lib/mail/engine/delivery";

function listen(handler: (socket: net.Socket) => void): Promise<{ server: net.Server; port: number }> {
    return new Promise((resolve) => {
        const server = net.createServer(handler);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            assert.ok(address && typeof address === "object");
            resolve({ server, port: address.port });
        });
    });
}

function close(server: net.Server): Promise<void> {
    return new Promise((resolve) => server.close(() => resolve()));
}

function connect(port: number): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: "127.0.0.1", port });
        socket.once("connect", () => resolve(socket));
        socket.once("error", reject);
    });
}

// Minimal line splitter for the mock server. Client commands are ASCII, so
// decoding here as utf8 is lossless.
function onLines(socket: net.Socket, handle: (line: string, socket: net.Socket) => void): void {
    let buffer = "";
    socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let index: number;
        while ((index = buffer.indexOf("\r\n")) !== -1) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            handle(line, socket);
        }
    });
}

test("EHLO multi-line reply in one TCP chunk is buffered and parsed", async () => {
    const { server, port } = await listen((socket) => {
        onLines(socket, (line, sock) => {
            if (line.startsWith("EHLO")) {
                sock.write("250-host\r\n250-SIZE 157286400\r\n250-8BITMIME\r\n250-STARTTLS\r\n250 SMTPUTF8\r\n");
            }
        });
        socket.write("220 ready\r\n");
    });
    const socket = await connect(port);
    try {
        const session = new SmtpSession(socket, 1000);
        await session.expect(220);
        await session.command("EHLO test.example", 250);
        assert.equal(session.supports("STARTTLS"), true);
        assert.equal(session.supports("SMTPUTF8"), true);
    }
    finally {
        socket.destroy();
        await close(server);
    }
});

test("pre-buffered lines split across chunks preserve UTF-8", async () => {
    const { server, port } = await listen((socket) => {
        onLines(socket, (line, sock) => {
            if (!line.startsWith("EHLO"))
                return;
            const reply = Buffer.from("250-host\r\n250-SIZE 1024\r\n250-سلام café\r\n250-CAFÉ\r\n250 SMTPUTF8\r\n", "utf8");
            // Split inside the first multi-byte Persian character and again
            // inside the word, so one data event ends mid-codepoint.
            const insideFirst = reply.indexOf(Buffer.from("س", "utf8")) + 1;
            const cuts = [0, 5, insideFirst, insideFirst + 3, reply.length];
            void (async () => {
                for (let i = 1; i < cuts.length; i++) {
                    if (cuts[i] <= cuts[i - 1])
                        continue;
                    sock.write(reply.subarray(cuts[i - 1], cuts[i]));
                    await new Promise((resolve) => setTimeout(resolve, 5));
                }
            })();
        });
    });
    const socket = await connect(port);
    try {
        const session = new SmtpSession(socket, 2000);
        await session.command("EHLO test.example", 250);
        assert.equal(session.supports("سلام"), true);
        assert.equal(session.supports("café"), true);
        assert.equal(session.supports("SIZE"), true);
    }
    finally {
        socket.destroy();
        await close(server);
    }
});

test("QUIT resolves when the server sends 221 and immediately closes", async () => {
    const { server, port } = await listen((socket) => {
        onLines(socket, (line, sock) => {
            if (line.startsWith("QUIT")) {
                sock.write("221 bye\r\n");
                sock.end();
            }
        });
    });
    const socket = await connect(port);
    try {
        const session = new SmtpSession(socket, 1000);
        await session.command("QUIT", 221, true);
    }
    finally {
        socket.destroy();
        await close(server);
    }
});

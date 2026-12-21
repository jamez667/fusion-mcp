import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { fusionExec } from '../src/fusion.ts';

/** Fake FusionBridge: reads to NUL, hands the request to reply(), writes what it returns. */
function fakeBridge(reply: (code: string, sock: net.Socket) => void): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      let data = '';
      sock.on('data', (d) => {
        data += d.toString('utf8');
        if (data.endsWith('\0')) reply(data.slice(0, -1), sock);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ port: (srv.address() as net.AddressInfo).port, close: () => srv.close() }));
  });
}

test('round-trips code and output with NUL framing', async () => {
  const b = await fakeBridge((code, sock) => sock.write(`ran: ${code}\0`));
  try {
    assert.equal(await fusionExec(b.port, 'print("héllo")'), 'ran: print("héllo")');
  } finally {
    b.close();
  }
});

test('joins a reply split across chunks', async () => {
  const b = await fakeBridge((_code, sock) => {
    sock.write('part one, ');
    setTimeout(() => sock.write('part two\0'), 20);
  });
  try {
    assert.equal(await fusionExec(b.port, 'x'), 'part one, part two');
  } finally {
    b.close();
  }
});

test('says the add-in is not running when nothing listens', async () => {
  const b = await fakeBridge(() => {});
  b.close();
  await assert.rejects(fusionExec(b.port, 'x'), /add-in not running/);
});

test('times out when Fusion never answers', async () => {
  const b = await fakeBridge(() => {});
  try {
    await assert.rejects(fusionExec(b.port, 'x', 200), /did not answer/);
  } finally {
    b.close();
  }
});

test('reports a connection closed without an answer', async () => {
  const b = await fakeBridge((_code, sock) => sock.end());
  try {
    await assert.rejects(fusionExec(b.port, 'x'), /closed the connection/);
  } finally {
    b.close();
  }
});

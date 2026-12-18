import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { readRuntimeConfig } from '../../apps/web/lib/runtime-config.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function withVerificationMethod(value: string | undefined, run: () => void) {
  const previous = process.env.LDPASS_RIDE_CODE_VERIFICATION_METHOD;
  if (value === undefined) {
    delete process.env.LDPASS_RIDE_CODE_VERIFICATION_METHOD;
  } else {
    process.env.LDPASS_RIDE_CODE_VERIFICATION_METHOD = value;
  }
  try {
    run();
  } finally {
    if (previous === undefined) {
      delete process.env.LDPASS_RIDE_CODE_VERIFICATION_METHOD;
    } else {
      process.env.LDPASS_RIDE_CODE_VERIFICATION_METHOD = previous;
    }
  }
}

test('verificationMethod 默认 pin，可显式切换 server_account', () => {
  withVerificationMethod(undefined, () => {
    assert.equal(readRuntimeConfig().ldpassRideCodeVerificationMethod, 'pin');
  });
  withVerificationMethod('pin', () => {
    assert.equal(readRuntimeConfig().ldpassRideCodeVerificationMethod, 'pin');
  });
  withVerificationMethod('server_account', () => {
    assert.equal(readRuntimeConfig().ldpassRideCodeVerificationMethod, 'server_account');
  });
});

test('verificationMethod 非法值回退 pin', () => {
  for (const value of ['', 'SERVER_ACCOUNT', 'pin ', 'unknown', 'server-account']) {
    withVerificationMethod(value, () => {
      assert.equal(readRuntimeConfig().ldpassRideCodeVerificationMethod, 'pin');
    });
  }
  withVerificationMethod('  server_account  ', () => {
    assert.equal(readRuntimeConfig().ldpassRideCodeVerificationMethod, 'server_account');
  });
});

test('乘车码创建 action link 时消费配置，不再硬编码 pin', async () => {
  const source = await readFile(
    path.join(repositoryRoot, 'apps/web/lib/ride-code-workflow.ts'),
    'utf8',
  );
  assert.match(source, /verificationMethod:\s*config\.ldpassRideCodeVerificationMethod/);
  assert.doesNotMatch(source, /verificationMethod:\s*'pin'/);
});

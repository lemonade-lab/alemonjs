import { mock } from 'node:test';
import { authenticate } from '../lib/application/runtime/console/auth.js';

// Exercise the same single-use terminal login as the panel, with a private test console.
export async function consoleSession() {
  let output = '';
  const capture = mock.method(process.stderr, 'write', text => {
    output += text;
    return true;
  });
  try {
    const { id } = await authenticate('auth-code', '', {});
    const value = output.match(/管理验证码：(\d{8})/)[1];
    const { token } = await authenticate('auth-login', '', { method: 'code', id, value });
    return token;
  } finally {
    capture.mock.restore();
  }
}

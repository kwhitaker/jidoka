#!/usr/bin/env node
// Logs a local test account in and prints what the app keeps in localStorage. jidoka writes each
// string value into the browser for the app's origin, and a command can read one as
// {login.<key>}. The credentials come from the environment, never from the config.
const api = process.env.JIDOKA_API_URL ?? 'http://localhost:3000';
const email = process.env.SHOP_TEST_EMAIL;
const password = process.env.SHOP_TEST_PASSWORD;
if (!email || !password) {
  console.error('login: set SHOP_TEST_EMAIL and SHOP_TEST_PASSWORD');
  process.exit(1);
}

let response;
try {
  response = await fetch(`${api}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
} catch {
  console.error(`login: the API at ${api} did not answer. Run: jidoka api start`);
  process.exit(1);
}
if (!response.ok) {
  console.error(`login: POST ${api}/auth/login returned ${response.status}`);
  process.exit(1);
}

const { accessToken } = await response.json();
if (typeof accessToken !== 'string') {
  console.error('login: the response has no accessToken');
  process.exit(1);
}
process.stdout.write(`${JSON.stringify({ auth_token: accessToken })}\n`);

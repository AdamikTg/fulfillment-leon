import { makeHash } from '../src/auth.js';
let input='';
for await (const chunk of process.stdin) input+=chunk;
const password=input.replace(/\r?\n$/,'');
if(!password || password.length>128) {
  console.error('Передайте пароль до 128 символов через stdin.');
  process.exitCode=1;
} else {
  console.log(await makeHash(password));
}

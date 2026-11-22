// Run by git (GIT_ASKPASS) or ssh-keygen (SSH_ASKPASS) with the question as its argument. It holds no secret: it only asks
// the Legit server, which decides whether to answer. Exit status 1 and no output mean "no answer".
import net from 'node:net';

const socketPath = process.env.LEGIT_ASKPASS_SOCK;
const nonce = process.env.LEGIT_ASKPASS_NONCE;
if (!socketPath || !nonce) process.exit(1);

let data = '';
const connection = net.createConnection(socketPath);
connection.setEncoding('utf8');
connection.setTimeout(5000, () => process.exit(1));
connection.on('error', () => process.exit(1));
connection.on('connect', () => connection.write(`${JSON.stringify({ nonce, prompt: process.argv[2] ?? '' })}\n`));
connection.on('data', (chunk) => {
  data += chunk;
});
connection.on('end', () => {
  let reply = null;
  try {
    reply = JSON.parse(data.split('\n')[0]);
  } catch {
    reply = null;
  }
  if (reply?.ok !== true || typeof reply.value !== 'string') process.exit(1);
  process.stdout.write(`${reply.value}\n`, () => process.exit(0));
});

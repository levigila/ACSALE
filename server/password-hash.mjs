import bcrypt from "bcryptjs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

if (!process.stdin.isTTY) throw new Error("Execute este comando em um terminal interativo.");
let muted = false;
const output = new Writable({
  write(chunk, encoding, callback) {
    if (!muted) process.stdout.write(chunk, encoding);
    callback();
  }
});
const prompt = createInterface({ input: process.stdin, output, terminal: true });
const ask = (label) => new Promise((resolve) => {
  process.stdout.write(label);
  muted = true;
  prompt.question("", (answer) => {
    muted = false;
    process.stdout.write("\n");
    resolve(answer);
  });
});
const password = await ask("Senha (não será exibida): ");
const confirmation = await ask("Confirme a senha: ");
prompt.close();
if (password !== confirmation || password.length < 16 || Buffer.byteLength(password, "utf8") > 72) {
  throw new Error("As senhas devem coincidir, ter pelo menos 16 caracteres e no máximo 72 bytes UTF-8.");
}
console.log("ADMIN_PASSWORD_HASH (mantenha privado):");
console.log(await bcrypt.hash(password, 12));

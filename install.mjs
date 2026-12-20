// Kept for old instructions: `node install.mjs` = `wingman install`, `node install.mjs --off` = `wingman install --off`.
import { install } from './src/install.mjs';
install(process.argv.slice(2));

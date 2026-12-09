// Re-export the shared validator so the server and the browser use identical rules.
export { base58Decode, isSolanaAddress, cleanQuery } from '../public/js/validate.js';

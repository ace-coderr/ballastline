// Must be the first import in main.tsx: web3.js and spl-token read Buffer while loading.
import { Buffer } from "buffer";

(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;

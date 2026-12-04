declare module 'wawoff2' {
  export function compress(ttf: Uint8Array | Buffer): Promise<Uint8Array>;
  export function decompress(woff2: Uint8Array | Buffer): Promise<Uint8Array>;
  const _default: { compress: typeof compress; decompress: typeof decompress };
  export default _default;
}

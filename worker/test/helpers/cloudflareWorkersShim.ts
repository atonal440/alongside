/** Minimal shim for `cloudflare:workers` when running Worker unit tests in Node Vitest. */
export class DurableObject<Env = unknown> {
  constructor(
    protected readonly ctx: unknown,
    protected readonly env: Env,
  ) {}
}

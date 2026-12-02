export function GET(): Response {
  return Response.json({ ok: true, service: "ballastline-api", time: new Date().toISOString() });
}

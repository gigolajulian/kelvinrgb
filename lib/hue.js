// NZXT hub lighting is painted by the sidecar, not OpenRGB: OpenRGB 1.1 miscounts its channels (see sidecar.cs NzxtHub).
const isHub = (name) => /^NZXT (Smart Device|RGB & Fan)/i.test(name);
// [{red, green, blue}] for every LED, channel after channel -> one flat [r, g, b, ...] list per channel
function split(colors, counts) {
  let i = 0;
  return counts.map((n) => colors.slice(i, (i += n)).flatMap((c) => [c.red, c.green, c.blue]));
}
module.exports = { isHub, split };

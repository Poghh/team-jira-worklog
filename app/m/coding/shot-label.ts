/**
 * What a mockup image shows, from its name `<slug>[--<option>][_<state>].png`:
 * the state's title the agent gave (else its key in words), the option, and the
 * `_<state>` tail the agent's notes refer to.
 */
export function shotLabel(file: string, opts: Array<{ slug: string; option: string; title?: string; states?: Array<{ key: string; title: string }> }> = []): { title: string; option: string; tail: string } {
  const base = file.replace(/\.(png|jpe?g|svg)$/i, '')
  const own = [...opts].sort((a, b) => b.slug.length - a.slug.length).find((o) => base.startsWith(o.slug))
  const rest = own ? base.slice(own.slug.length) : base.includes('--') ? base.slice(base.indexOf('--')) : base.includes('_') ? base.slice(base.indexOf('_')) : ''
  const m = /^(?:--([a-z0-9]+))?(?:_(.+))?$/i.exec(rest)
  const option = (m?.[1] ?? '').toUpperCase()
  const key = m?.[2] ?? ''
  const given = opts
    .filter((o) => (!own || o.slug === own.slug) && (!option || o.option === option || !o.option))
    .flatMap((o) => o.states ?? [])
    .find((s) => s.key === key)?.title
  const words = key ? key.replace(/[-_]+/g, ' ') : 'màn chính'
  return { title: given || words, option, tail: key ? `_${key}` : '' }
}

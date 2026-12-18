export const backdrop = process.env.COMPARE_BACKDROP
export const compare = backdrop || process.env.COMPARE_STUDIO
export const cases = {
  ...(backdrop
    ? { rover1: '../rover/agentic3d-1/revised.json', rover2: '../rover/agentic3d-2/revised.json' }
    : {}),
  bird1: '../songbird/agentic3d-1/revised.json',
  bird2: '../songbird/agentic3d-2/revised.json',
  speaker: '../../examples/stereo.json',
  pendant: '../../examples/openwork.json',
  ...(compare ? { hop: '../hop/scene.json', lamp: '../lamp/agentic3d-edit/scene.json' } : {}),
}
export const dir = backdrop
  ? '.local/backdrop'
  : process.env.COMPARE_STUDIO
    ? '.local/matte'
    : '.local/gloss'

export const repeat = process.argv.includes('--repeat')
export const file = (name) => new URL((repeat ? 'repeat/' : '') + name, import.meta.url)
export const deliveries = ['agentic3d', 'blender', 'agentic3d-edit', 'blender-edit']

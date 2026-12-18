import { replay } from '../replay-delivery.mjs'
for (const engine of ['direct', 'client']) replay(import.meta.url, 'studio', engine)

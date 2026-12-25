// Insert the operator's play key into the LOCAL dev database so the
// live-verification harness can authenticate. Idempotent: keyed on the
// sha256 hash. Same limits as the production play key (none — the play key
// is the unlimited "sk-play-…" owner key).
import { createHash } from 'crypto'
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()
const keyString = process.env.GW_KEY || fs.readFileSync('/home/z/my-project/audit-key.txt','utf8').trim()

async function main() {
  const keyHash = createHash('sha256').update(keyString).digest('hex')
  const existing = await prisma.apiKey.findUnique({ where: { keyHash } })
  if (existing) {
    console.log('play key already present:', existing.id)
    return
  }
  const created = await prisma.apiKey.create({
    data: {
      name: 'live-verify-play-key',
      keyPrefix: 'sk-play-8rpb',
      keyHash,
      active: true,
    },
  })
  console.log('created key:', created.id)
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())

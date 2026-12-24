// What the app keeps in memory outside its screens (lists, drafts, files) belongs to the person
// signed in. Each store says here how to forget it, so the next person on the same computer
// finds none of it.

const stores = new Set<() => void>()
let generation = 0

export function forgetWithAccount(forget: () => void): void {
  stores.add(forget)
}

/** Changes whenever the account's data is forgotten: a request asked before that belongs to nobody. */
export function accountGeneration(): number {
  return generation
}

export function forgetAccountData(): void {
  generation++
  stores.forEach((forget) => forget())
}

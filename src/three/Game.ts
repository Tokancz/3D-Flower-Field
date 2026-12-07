// Herní pravidla, uložená hra a dopočet za dobu, kdy byla hra zavřená.
// Čistá logika bez Three.js → dá se snadno číst i ladit.

const SAVE_KEY = 'flower-oasis:save'
const OLD_SAVE_KEY = 'flower-oasis:planted' // první verze ukládala jen počet kytek

export const RULES = {
    firstBee: [100, 150] as const,   // první včelka přiletí po náhodném počtu kytek z rozsahu
    secondBee: [250, 500] as const,  // druhá včelka
    // Rande po breedBase × včelek^1,5 opyleních → s každou včelkou trvá další o kus déle
    // (2 včelky ≈ 4,5 min, 10 ≈ 10 min, 29 ≈ 17 min; celý úl za ~5,5 h hraní)
    breedBase: 25,
    maxBees: 30,
    // Dopočet: kolik toho jedna včelka průměrně stihne za sekundu (změřeno ve hře:
    // cyklus let + opylování ≈ 5,5 s, čtvrtina cyklů je nesení pylu)
    seedsPerBeePerSecond: 0.04,
    pollinationsPerBeePerSecond: 0.13,
    maxAwaySeconds: 12 * 60 * 60,    // víc než 12 h se nedopočítává
    minAwaySeconds: 10,              // kratší nepřítomnost nestojí za zmínku
}

export type GameState = {
    planted: number
    bees: number
    pollinations: number  // opylení od posledního narození včelky
    firstBeeAt: number
    secondBeeAt: number
    lastSeen: number      // Date.now() při posledním uložení
}

const randInt = ([min, max]: readonly [number, number]) => min + Math.floor(Math.random() * (max - min + 1))

export function loadGame(): GameState {
    const fresh: GameState = {
        planted: 1,
        bees: 0,
        pollinations: 0,
        firstBeeAt: randInt(RULES.firstBee),
        secondBeeAt: randInt(RULES.secondBee),
        lastSeen: Date.now(),
    }
    try {
        const raw = localStorage.getItem(SAVE_KEY)
        if (raw) return { ...fresh, ...JSON.parse(raw) }
        // Starý formát → převzít počet kytek
        const old = Number(localStorage.getItem(OLD_SAVE_KEY))
        if (old > 0) fresh.planted = old
    } catch {
        // Poškozená / nedostupná data → nová hra
    }
    return fresh
}

export function saveGame(state: GameState) {
    state.lastSeen = Date.now()
    try {
        localStorage.setItem(SAVE_KEY, JSON.stringify(state))
        localStorage.removeItem(OLD_SAVE_KEY)
    } catch {
        // Soukromý režim / zakázané úložiště → hraje se dál, jen bez uložení
    }
}

export function clearGame() {
    try {
        localStorage.removeItem(SAVE_KEY)
        localStorage.removeItem(OLD_SAVE_KEY)
    } catch {
        /* nic */
    }
}

// Kolik opylení je potřeba na další včelku
export const breedTarget = (bees: number) => Math.round(RULES.breedBase * Math.pow(bees, 1.5))

// Další včelka přiletí sama po dosažení počtu kytek (jen první dvě). null = už se množí.
export function nextBeeAt(state: GameState, bees: number) {
    if (bees === 0) return state.firstBeeAt
    if (bees === 1) return state.secondBeeAt
    return null
}

// Dopočet za nepřítomnost: simulace po sekundách s průměrnými rychlostmi.
// Nemění `state` přímo – vrátí, kolik kytek a včelek přibylo a nový počet opylení.
export function simulateAway(state: GameState, bees: number, total: number, seconds: number) {
    let planted = state.planted
    let pollinations = state.pollinations
    let seeds = 0 // zlomky kytek se sčítají, dokud nedají celou
    const startBees = bees
    const steps = Math.floor(Math.min(seconds, RULES.maxAwaySeconds))

    for (let t = 0; t < steps && bees > 0 && planted < total; t++) {
        seeds += bees * RULES.seedsPerBeePerSecond
        const whole = Math.floor(seeds)
        seeds -= whole
        planted = Math.min(total, planted + whole)

        pollinations += bees * RULES.pollinationsPerBeePerSecond
        // Plný úl → opylení se už nesčítají
        if (bees >= RULES.maxBees) pollinations = 0
        if (bees === 1 && planted >= state.secondBeeAt) bees = 2
        else if (bees >= 2 && bees < RULES.maxBees && pollinations >= breedTarget(bees)) {
            bees++
            pollinations = 0
        }
    }
    return { flowers: planted - state.planted, bees: bees - startBees, pollinations: Math.floor(pollinations) }
}

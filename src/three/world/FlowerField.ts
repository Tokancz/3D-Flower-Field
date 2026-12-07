import * as THREE from 'three'
import type GUI from 'lil-gui'
import { ATLAS, createFlowerGeometry } from './flowerAtlas'
import { HILL_RADIUS, getHillHeight } from './Hill'
import vertexShader from '../shaders/flower.vert.glsl?raw'
import fragmentShader from '../shaders/flower.frag.glsl?raw'
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js'

// Generátor náhody se "seedem": stejný seed → vždy stejná čísla.
// Math.random() by při každém přegenerování dal jiné kytky a nešlo by porovnávat.
function createRandom(seed: number) {
    return () => {
        seed |= 0
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

// Kolik bodů si pamatuje stopa myši. Víc = delší vlna, ale shader dělá víc práce
// (každý vrchol každé kytky projde všechny body).
const TRAIL_SIZE = 16
const _rawVelocity = new THREE.Vector2()

// Hodnoty pro atribut aBirth (kdy byla kytka zasazená, v sekundách uTime)
const NOT_PLANTED = 1e6   // „v budoucnu“ → ještě nevyrostla
const PLANTED_LONG_AGO = -1e6 // dávno vyrostlá (načtený postup) → žádná animace

// Stav jednoho místa na kopci (podle ranku)
const FREE = 0
const PLANTED = 1
const RESERVED = 2 // včelka k němu nese pyl → klik ho přeskočí

export class FlowerField {
    // Group = "složka" ve scéně, Experience přidá jen ji a nemusí vědět, kolik druhů máme
    group = new THREE.Group()
    private meshes: THREE.InstancedMesh[]
    private material: THREE.ShaderMaterial
    // Stav myši pro stopu. Vector2 = pozice na zemi (x, z) – výška nás nezajímá.
    private mouse = {
        point: new THREE.Vector2(),
        hasPoint: false,
        moving: false,
        prev: new THREE.Vector2(),
        hasPrev: false,
        velocity: new THREE.Vector2(),
        lastSample: new THREE.Vector2(Infinity, Infinity),
        next: 0,             // kam v kruhovém bufferu zapsat další bod
        spacing: 0.35,       // vzdálenost mezi body stopy
        referenceSpeed: 10,  // při jaké rychlosti (jednotky/s) je vlna nejsilnější
    }
    private flowerSize = 2
    // Pozice všech květů [x, y, z, x, y, z, ...] → podle nich létají včelky.
    // Float32Array místo pole Vector3: 15 000 objektů by zbytečně zabíralo paměť.
    // Pořadí = „rank“: 0 je kytka na vršku, pak náhodně směrem od středu ven.
    private blooms = new Float32Array(0)
    private totalCount = 0
    // ── Hra ──
    planted = 1                 // kolik kytek je zasazeno
    // Klik sází nejbližší volné místo ke středu, včelky kamkoli k okraji zahrady
    // → zasazené kytky nemusí jít popořadě. Proto stav pro každé místo + seznam zasazených.
    private spot = new Uint8Array(0)        // FREE / PLANTED / RESERVED pro každý rank
    private plantedList = new Uint32Array(0) // ranky zasazených (pro včelky: kam létat)
    private cursor = 0                       // nejmenší rank, který ještě není zasazený
    private gameMode = false    // false = intro (včelky létají ke všem kytkám)
    private time = 0            // poslední uTime → čas zasazení nové kytky
    // rank → do kterého meshe (druhu) a na který slot kytka patří
    private rankMesh = new Uint8Array(0)
    private rankSlot = new Uint32Array(0)
    private birth: THREE.InstancedBufferAttribute[] = []

    // ── Všechna "magická čísla" rozmístění na jednom místě → GUI je umí měnit ──
    settings = {
        count: 15000,
        seed: 1,
        // Velikost
        sizeFreq: 0.12,     // frekvence noise (menší = větší clustery)
        sizeRampMin: 0.2,   // "ColorRamp" úchyty
        sizeRampMax: 0.7,
        clusterMin: 0.6,    // nejmenší/největší kytka v clusteru
        clusterMax: 1.2,
        edgeStart: 0.45,    // kde od kraje začnou řídnout a zmenšovat se (0–1)
        edgeRadius: 1.0,    // jak daleko se sází (1 = až k okraji kopce)
        edgeNoise: 0.15,    // jak moc je okraj rozvlněný (0 = dokonalý kruh)
        edgeNoiseFreq: 0.2, // velikost "zátok" na okraji
        edgeMinScale: 0.7,  // jak malé jsou úplně na kraji
        jitter: 0.3,        // ± náhoda velikosti
        // Barva (HSL odstín 0–1: 0.5 tyrkysová, 0.6 modrá, 0.75 fialová)
        colorFreq: 0.01,
        hueMin: 0.6,
        hueMax: 0.7,
        lightMin: 0.5,
        lightMax: 0.62,
        saturation: 0.9,
        // Druh kytky
        typeFreq: 0.1,
        typeBlend: 0.15,    // jak moc se druhy na hranici promíchají
    }

    constructor(count: number, private fog: THREE.Fog, loadingManager?: THREE.LoadingManager) {
        this.settings.count = count
        const flowerSize = this.flowerSize
        this.blooms = new Float32Array(count * 3)
        this.rankMesh = new Uint8Array(count)
        this.rankSlot = new Uint32Array(count)
        this.spot = new Uint8Array(count)
        this.plantedList = new Uint32Array(count)

        // Manager od Experience → ten pozná, kdy je VŠECHNO načtené, a spustí intro
        const textureLoader = new THREE.TextureLoader(loadingManager)

        const flowerTexture = textureLoader.load(import.meta.env.BASE_URL + 'textures/flowers/Chamomile_1K_albedo.png')
        const flowerAlpha = textureLoader.load(import.meta.env.BASE_URL + 'textures/flowers/Chamomile_1K_alpha.png')

        flowerTexture.colorSpace = THREE.SRGBColorSpace

        this.material = new THREE.ShaderMaterial({
            vertexShader,
            fragmentShader,
            side: THREE.DoubleSide,
            uniforms: {
                uMap: { value: flowerTexture },
                uAlphaMap: { value: flowerAlpha },
                uFogColor: { value: fog.color },
                uFogNear: { value: fog.near },
                uFogFar: { value: fog.far },
                uTime: { value: 0 },
                uFlowerHeight: { value: flowerSize },
                uPetalColor: { value: new THREE.Color('#4dacff') },
                // Stopa myši: pole bodů. Čas -1000 = "dávno" → zatím nic nedělají
                uTrail: { value: Array.from({ length: TRAIL_SIZE }, () => new THREE.Vector4()) },
                uTrailTime: { value: new Array(TRAIL_SIZE).fill(-1000) },
                uMouseRadius: { value: 2. },
                uWaveStrength: { value: 0.7 },
                uWaveFreq: { value: 4.5 },
                uWaveDamping: { value: 2.2 },
                uWaveDelay: { value: 0.12 },
                uWaveSpread: { value: 0.4 },
                // Dřív napevno v shaderu → teď uniformy, ať je GUI může měnit
                uWindStrength: { value: 0.1 },
                uWindSpeed: { value: 1.0 },
                // Intro: Anime.js animuje uGrow 0 → 1 (přes `growth` níže)
                uGrow: { value: 1 },
                uGrowSpread: { value: 1.5 },
                uGrowRadius: { value: HILL_RADIUS },
                // Hra: 0 = intro (jen uGrow), 1 = zasazené kytky drží (aBirth)
                uShowPlanted: { value: 0 },
                uPlantDuration: { value: 0.9 },
            },
            // defines = konstanty vložené do shaderu jako `#define TRAIL_SIZE 16`.
            // Délka pole a cyklu v GLSL musí být známá předem, uniform na to nestačí.
            defines: { TRAIL_SIZE },
        })

        // ── Druhy kytek: stejný stonek, jiný květ ──
        // Každý druh = vlastní geometrie = vlastní InstancedMesh. Materiál sdílí všechny.
        const types = [ATLAS.bloom, ATLAS.bloom2]

        // Kapacita `count` (víc se do meshe nevejde), skutečný počet nastaví scatter() přes mesh.count
        this.meshes = types.map((bloomRect) => {
            const geometry = createFlowerGeometry(flowerSize, bloomRect)
            // Čas zasazení pro každou instanci (čte ho vertex shader)
            const birth = new THREE.InstancedBufferAttribute(new Float32Array(count).fill(NOT_PLANTED), 1)
            birth.setUsage(THREE.DynamicDrawUsage) // budeme přepisovat po jedné kytce
            geometry.setAttribute('aBirth', birth)
            this.birth.push(birth)
            const mesh = new THREE.InstancedMesh(geometry, this.material, count)
            this.group.add(mesh)
            return mesh
        })

        this.scatter()
    }

    // Rozmístí kytky podle this.settings. Dá se volat znovu → GUI ji zavolá po změně.
    scatter() {
        const S = this.settings
        const { lerp, smoothstep } = THREE.MathUtils

        const random = createRandom(S.seed)
        const noise = new SimplexNoise({ random }) // i noise dostane seed

        // ── Pomocné objekty: vytvořit JEDNOU, v cyklu jen přepisovat ──
        const matrix = new THREE.Matrix4()
        const position = new THREE.Vector3()
        const quaternion = new THREE.Quaternion()
        const scale = new THREE.Vector3()
        const upAxis = new THREE.Vector3(0, 1, 0)
        const petalColor = new THREE.Color()

        for (const mesh of this.meshes) mesh.count = 0 // vyprázdnit, budeme přičítat

        // ── Hra: nejdřív vygenerovat všechny pozice, pak je seřadit od středu ven ──
        // `order` = „náhodná vzdálenost“: skutečná vzdálenost + trocha náhody
        // → kytky přibývají zhruba v kruhu, ale okraj kruhu je rozházený.
        const xs = new Float32Array(S.count)
        const zs = new Float32Array(S.count)
        const order = new Float32Array(S.count)
        for (let i = 0; i < S.count; i++) {
            // ── 1) Pozice + řídnutí ke kraji (rejection sampling) ──
            // Vyber náhodné místo. Čím blíž kraji, tím větší šance, že ho zahodíme a zkusíme jiné.
            // → kytky u kraje postupně řídnou, místo aby končily ostrou čarou.
            let x = 0
            let z = 0
            let edgeFalloff = 0
            for (let attempt = 0; attempt < 30; attempt++) {
                const angle = random() * Math.PI * 2
                const r = HILL_RADIUS * S.edgeRadius * Math.sqrt(random())
                x = r * Math.cos(angle)
                z = r * Math.sin(angle)

                // Spherical gradient: 1 uprostřed → 0 na okraji kopce
                const center = 1 - r / HILL_RADIUS
                // Noise posune hranici dovnitř/ven → okraj není dokonalý kruh
                const wobble = noise.noise(x * S.edgeNoiseFreq + 300, z * S.edgeNoiseFreq + 300) * S.edgeNoise
                // "ColorRamp": uvnitř 1 (vždy zůstane), u kraje → 0 (skoro vždy zahodit)
                edgeFalloff = smoothstep(center + wobble, 0.0, S.edgeStart)

                if (random() < edgeFalloff) break // přijato
            }
            // První kytka hry roste přesně na vršku kopce
            if (i === 0) x = z = 0
            xs[i] = x
            zs[i] = z
            order[i] = i === 0 ? -1 : Math.hypot(x, z) / HILL_RADIUS + random() * 0.12
        }

        // Indexy seřazené podle `order` → ranks[0] = vršek, ranks[poslední] = okraj
        const ranks = Array.from({ length: S.count }, (_, i) => i).sort((a, b) => order[a]! - order[b]!)

        for (let rank = 0; rank < S.count; rank++) {
            const i = ranks[rank]!
            const x = xs[i]!
            const z = zs[i]!
            const r = Math.hypot(x, z)
            const wobble = noise.noise(x * S.edgeNoiseFreq + 300, z * S.edgeNoiseFreq + 300) * S.edgeNoise
            const edgeFalloff = smoothstep(1 - r / HILL_RADIUS + wobble, 0.0, S.edgeStart)

            // ── 2) Noise pro clustery velikosti ──
            const rawSize = noise.noise(x * S.sizeFreq, z * S.sizeFreq) * 0.5 + 0.5
            // "ColorRamp" na noise: roztáhne kontrast, ať jsou clustery vidět
            const sizeNoise = smoothstep(rawSize, S.sizeRampMin, S.sizeRampMax)

            position.set(x, getHillHeight(x, z), z)

            quaternion.setFromAxisAngle(upAxis, random() * Math.PI * 2)

            // ── 3) Kombinace: noise určí velikost v clusteru, gradient ji u kraje stáhne ──
            const clusterScale = lerp(S.clusterMin, S.clusterMax, sizeNoise)
            const edgeScale = lerp(S.edgeMinScale, 1.0, edgeFalloff)
            const jitter = 1 + (random() * 2 - 1) * S.jitter
            const s = clusterScale * edgeScale * jitter
            scale.set(s, s, s)

            matrix.compose(position, quaternion, scale)

            // Zapamatovat, kde je květ (vršek stonku × velikost kytky)
            this.blooms[rank * 3] = x
            this.blooms[rank * 3 + 1] = position.y + this.flowerSize * 0.97 * s
            this.blooms[rank * 3 + 2] = z

            // ── 4) Třetí noise: který druh kytky tu roste? ──
            const typeNoise = noise.noise(x * S.typeFreq + 200, z * S.typeFreq + 200) * 0.5 + 0.5
            const blend = (random() * 2 - 1) * S.typeBlend
            const typeIndex = typeNoise + blend > 0.5 ? 1 : 0

            const mesh = this.meshes[typeIndex]!
            const slot = mesh.count++ // vezmi další volné místo v tomhle meshi
            mesh.setMatrixAt(slot, matrix)
            this.rankMesh[rank] = typeIndex
            this.rankSlot[rank] = slot

            // ── 5) Druhý noise pro barvu: jiná frekvence + posun (+100) = jiný vzor ──
            const rawColor = noise.noise(x * S.colorFreq + 100, z * S.colorFreq + 100) * 0.5 + 0.5
            const colorNoise = smoothstep(rawColor, 0.25, 0.75)
            petalColor.setHSL(
                lerp(S.hueMin, S.hueMax, colorNoise),
                S.saturation,
                lerp(S.lightMin, S.lightMax, colorNoise),
            )
            mesh.setColorAt(slot, petalColor)
        }

        this.totalCount = S.count
        // Ranky se přeskládaly → postup znovu jako „prvních N od středu“
        this.setPlanted(this.planted)

        for (const mesh of this.meshes) {
            mesh.instanceMatrix.needsUpdate = true
            mesh.instanceColor!.needsUpdate = true
            // Kytky se přesunuly → přepočítat obal pro frustum culling (jinak by mohly "mizet")
            mesh.computeBoundingSphere()
        }
    }

    // Každý objekt si přidá vlastní složku do GUI → Experience nemusí znát detaily
    setupGui(gui: GUI) {
        const folder = gui.addFolder('Kytky')
        const u = this.material.uniforms

        // ── Uniformy: shader je čte každý snímek → změna je vidět hned ──
        const wind = folder.addFolder('Vítr & myš')
        wind.add(u.uWindStrength!, 'value', 0, 0.5, 0.01).name('síla větru')
        wind.add(u.uWindSpeed!, 'value', 0, 3, 0.01).name('rychlost větru')
        wind.add(u.uMouseRadius!, 'value', 0.5, 8, 0.1).name('myš: poloměr')
        wind.add(u.uWaveStrength!, 'value', 0, 2, 0.01).name('vlna: síla')
        wind.add(u.uWaveFreq!, 'value', 1, 20, 0.1).name('vlna: frekvence')
        wind.add(u.uWaveDamping!, 'value', 0.3, 8, 0.1).name('vlna: útlum')
        wind.add(u.uWaveDelay!, 'value', 0, 0.5, 0.01).name('vlna: šíření')
        wind.add(u.uWaveSpread!, 'value', 0, 1.5, 0.01).name('vlna: do stran')
        wind.add(this.mouse, 'referenceSpeed', 1, 30, 0.5).name('myš: plná síla při')

        // ── Rozmístění: počítá se na CPU → po puštění posuvníku přegenerovat ──
        const S = this.settings
        const rescatter = () => this.scatter()

        const layout = folder.addFolder('Rozmístění')
        layout.add(S, 'seed', 1, 1000, 1).onFinishChange(rescatter)
        // max = kapacita meshe (víc se nevejde)
        layout.add(S, 'count', 100, this.meshes[0]!.instanceMatrix.count, 100).name('počet').onFinishChange(rescatter)
        layout.add(S, 'typeFreq', 0.01, 0.5, 0.01).name('druh: frekvence').onFinishChange(rescatter)
        layout.add(S, 'typeBlend', 0, 0.5, 0.01).name('druh: promíchání').onFinishChange(rescatter)

        const size = folder.addFolder('Velikost')
        size.add(S, 'sizeFreq', 0.01, 0.5, 0.01).name('frekvence').onFinishChange(rescatter)
        size.add(S, 'sizeRampMin', 0, 1, 0.01).name('ramp min').onFinishChange(rescatter)
        size.add(S, 'sizeRampMax', 0, 1, 0.01).name('ramp max').onFinishChange(rescatter)
        size.add(S, 'clusterMin', 0.1, 2, 0.01).name('cluster min').onFinishChange(rescatter)
        size.add(S, 'clusterMax', 0.1, 2, 0.01).name('cluster max').onFinishChange(rescatter)
        size.add(S, 'edgeStart', 0.01, 1, 0.01).name('okraj: začátek').onFinishChange(rescatter)
        size.add(S, 'edgeMinScale', 0, 1, 0.01).name('okraj: velikost').onFinishChange(rescatter)
        size.add(S, 'edgeRadius', 0.5, 1, 0.01).name('okraj: dosah').onFinishChange(rescatter)
        size.add(S, 'edgeNoise', 0, 0.5, 0.01).name('okraj: rozvlnění').onFinishChange(rescatter)
        size.add(S, 'edgeNoiseFreq', 0.02, 0.6, 0.01).name('okraj: frekvence').onFinishChange(rescatter)
        size.add(S, 'jitter', 0, 0.5, 0.01).name('náhoda').onFinishChange(rescatter)

        const color = folder.addFolder('Barva')
        color.add(S, 'colorFreq', 0.01, 0.5, 0.01).name('frekvence').onFinishChange(rescatter)
        color.add(S, 'hueMin', 0, 1, 0.005).name('odstín min').onFinishChange(rescatter)
        color.add(S, 'hueMax', 0, 1, 0.005).name('odstín max').onFinishChange(rescatter)
        color.add(S, 'lightMin', 0, 1, 0.01).name('jas min').onFinishChange(rescatter)
        color.add(S, 'lightMax', 0, 1, 0.01).name('jas max').onFinishChange(rescatter)
        color.add(S, 'saturation', 0, 1, 0.01).name('sytost').onFinishChange(rescatter)

        // Tlačítko: když přidáš funkci, lil-gui z ní udělá button
        folder.add({ log: () => console.log(JSON.stringify(S, null, 2)) }, 'log').name('📋 vypsat nastavení')

        // Detailní složky zavřené, ať GUI nezabírá půl obrazovky
        size.close()
        color.close()
    }

    // Getter + setter = "vlastnost", která ve skutečnosti zapisuje do uniformy.
    // Anime.js umí animovat jakoukoli číselnou vlastnost objektu → animate(flowerField, { growth: 1 })
    get growth() {
        return this.material.uniforms.uGrow!.value
    }
    set growth(value: number) {
        this.material.uniforms.uGrow!.value = value
    }

    // ── Hra ──

    get total() {
        return this.totalCount
    }

    // Konec intra: zasazené kytky od teď drží, včelky létají jen k nim.
    // Nezasazené zmizí, až Intro stáhne `growth` zpátky na 0.
    enterGame() {
        this.gameMode = true
        this.material.uniforms.uShowPlanted!.value = 1
    }

    // Nastaví postup bez animace (načtení uložené hry, reset, debug)
    // (uloží se jen počet → po načtení jsou zasazené prvních N od středu, nevadí to)
    setPlanted(count: number) {
        this.planted = THREE.MathUtils.clamp(Math.floor(count), 1, this.totalCount)
        for (let rank = 0; rank < this.totalCount; rank++) {
            const isPlanted = rank < this.planted
            this.spot[rank] = isPlanted ? PLANTED : FREE
            if (isPlanted) this.plantedList[rank] = rank
            this.birth[this.rankMesh[rank]!]!.array[this.rankSlot[rank]!] = isPlanted ? PLANTED_LONG_AGO : NOT_PLANTED
        }
        this.cursor = this.planted
        for (const birth of this.birth) birth.needsUpdate = true
    }

    get isFull() {
        return this.planted >= this.totalCount
    }

    // Klik: zasadí nejbližší volné místo ke středu (vyroste s animací).
    // Vrátí false, když je zahrada plná.
    plant() {
        const rank = this.findFree(this.cursor)
        if (rank < 0) return false
        this.plantRank(rank)
        return true
    }

    // Zasadí kytku na konkrétní místo (tam, kam dopadl pyl od včelky)
    plantRank(rank: number) {
        // Místo mezitím zabral někdo jiný (reset postupu…) → zasadit aspoň jinde
        if (this.spot[rank] === PLANTED) return this.plant()
        this.spot[rank] = PLANTED
        this.plantedList[this.planted++] = rank
        while (this.cursor < this.totalCount && this.spot[this.cursor] === PLANTED) this.cursor++

        const birth = this.birth[this.rankMesh[rank]!]!
        const slot = this.rankSlot[rank]!
        birth.array[slot] = this.time
        // Poslat na GPU jen tenhle jeden float, ne celé pole
        birth.addUpdateRange(slot, 1)
        birth.needsUpdate = true
        return true
    }

    // Zasadí najednou `count` kytek od středu ven (dopočet za nepřítomnost, debug).
    // Růst se rozloží do `spread` sekund → vlna místo bliknutí. Vrátí, kolik se vešlo.
    plantMany(count: number, spread = 0) {
        let done = 0
        for (; done < count; done++) {
            const rank = this.findFree(this.cursor)
            if (rank < 0) break
            this.spot[rank] = PLANTED
            this.plantedList[this.planted++] = rank
            while (this.cursor < this.totalCount && this.spot[this.cursor] === PLANTED) this.cursor++
            // Budoucí čas zasazení → shader ji nechá „čekat“ a pak vyroste
            this.birth[this.rankMesh[rank]!]!.array[this.rankSlot[rank]!] =
                this.time + (count > 1 ? (done / (count - 1)) * spread : 0)
        }
        // Hodně změn → poslat celé pole najednou (místo tisíců malých úseků)
        for (const birth of this.birth) {
            birth.clearUpdateRanges()
            birth.needsUpdate = true
        }
        return done
    }

    // První volné (ani zasazené, ani zamluvené) místo od `from`; -1 = žádné
    private findFree(from: number) {
        for (let rank = from; rank < this.totalCount; rank++) {
            if (this.spot[rank] === FREE) return rank
        }
        // Zbylá místa si zamluvily včelky → klik vezme i zamluvené (včelka pak zasadí jinde)
        for (let rank = from; rank < this.totalCount; rank++) {
            if (this.spot[rank] !== PLANTED) return rank
        }
        return -1
    }

    // Včelka chce zasadit: najde volné místo u okraje zahrady (náhodně, ale spíš blízko `near`),
    // zamluví ho a pozici květu zapíše do `target`. Vrátí rank, nebo -1 (plno / intro).
    reserveSeedSpot(near: THREE.Vector3, target: THREE.Vector3) {
        if (!this.gameMode || this.isFull) return -1
        // „Okraj“ = prvních pár volných míst za kurzorem; s velikostí zahrady se rozšiřuje
        const spread = Math.round(THREE.MathUtils.clamp(8 + this.planted * 0.08, 8, 400))
        let best = -1
        let bestDistance = Infinity
        for (let attempt = 0; attempt < 6; attempt++) {
            const rank = this.findFree(this.cursor + Math.floor(Math.random() * spread))
            if (rank < 0 || this.spot[rank] !== FREE) continue
            const d = Math.hypot(this.blooms[rank * 3]! - near.x, this.blooms[rank * 3 + 2]! - near.z)
            if (d < bestDistance) {
                bestDistance = d
                best = rank
            }
        }
        if (best < 0) best = this.findFree(this.cursor)
        if (best < 0 || this.spot[best] !== FREE) return -1

        this.spot[best] = RESERVED
        target.set(this.blooms[best * 3]!, this.blooms[best * 3 + 1]!, this.blooms[best * 3 + 2]!)
        return best
    }

    // Včelka to vzdala (polekala se) → místo zase volné
    releaseSeedSpot(rank: number) {
        if (this.spot[rank] === RESERVED) this.spot[rank] = FREE
    }

    // Najde náhodný květ poblíž bodu `near` (pro včelky). Výsledek zapíše do `target`.
    // Zkusí pár náhodných kytek a vezme tu, která je nejblíž ideální vzdálenosti.
    // `avoid` (volitelné) = místo, kterému se vyhnout (kurzor) → kytky blízko něj dostanou horší skóre
    getBloomNear(near: THREE.Vector3, target: THREE.Vector3, idealDistance = 5, avoid?: THREE.Vector2) {
        let bestScore = Infinity
        for (let attempt = 0; attempt < 12; attempt++) {
            // Během intra všechny kytky, ve hře jen zasazené
            const i = this.gameMode
                ? this.plantedList[Math.floor(Math.random() * this.planted)]! * 3
                : Math.floor(Math.random() * this.totalCount) * 3
            const dx = this.blooms[i]! - near.x
            const dz = this.blooms[i + 2]! - near.z
            let score = Math.abs(Math.hypot(dx, dz) - idealDistance)
            if (avoid) {
                // Čím blíž ke kurzoru, tím větší "trest" → včelka uletí na opačnou stranu
                const toAvoid = Math.hypot(this.blooms[i]! - avoid.x, this.blooms[i + 2]! - avoid.y)
                score += Math.max(0, idealDistance - toAvoid) * 2
            }
            if (score < bestScore) {
                bestScore = score
                target.set(this.blooms[i]!, this.blooms[i + 1]!, this.blooms[i + 2]!)
            }
        }
        return target
    }

    // Kde a jak silně myš právě "hrabe" v kytkách (pro včelky).
    // Zapíše pozici (x, z) do `out` a vrátí sílu 0–1 (0 = myš stojí / není nad kopcem).
    getMouseBrush(out: THREE.Vector2) {
        const m = this.mouse
        if (!m.hasPoint || !m.moving) return 0
        out.copy(m.point)
        return Math.min(m.velocity.length() / m.referenceSpeed, 1)
    }

    // Experience sem každý snímek pošle bod na kopci (nebo null, když myš není nad kopcem)
    // a rychlost kurzoru (0 = kurzor stojí, nebo se hýbe kamerou s drženým tlačítkem)
    setMouse(point: THREE.Vector3 | null, screenSpeed: number) {
        this.mouse.hasPoint = point !== null
        if (point) this.mouse.point.set(point.x, point.z)
        this.mouse.moving = screenSpeed > 0
    }

    update(elapsedTime: number, delta: number) {
        const u = this.material.uniforms
        u.uTime!.value = elapsedTime
        this.time = elapsedTime
        // Čísla se do uniformy zkopírují, ne propojí → při změně mlhy (GUI) je musíme přepsat
        u.uFogNear!.value = this.fog.near
        u.uFogFar!.value = this.fog.far

        this.updateMouseTrail(elapsedTime, delta)
    }

    private updateMouseTrail(time: number, delta: number) {
        const m = this.mouse
        const u = this.material.uniforms

        if (!m.hasPoint) {
            m.hasPrev = false
            m.velocity.set(0, 0)
            return
        }

        // ── Rychlost myši VE SVĚTĚ (jednotky/s) = o kolik se posunula / za jak dlouho ──
        if (m.hasPrev && delta > 0) {
            _rawVelocity.subVectors(m.point, m.prev).divideScalar(delta)
            // Vyhladit: jednotlivé snímky jsou "zubaté", průměr přes pár snímků ne
            m.velocity.lerp(_rawVelocity, 1 - Math.exp(-delta * 15))
        }
        m.prev.copy(m.point)
        m.hasPrev = true

        // ── Nový bod stopy, jen když se myš pohnula dost daleko od posledního ──
        if (!m.moving || m.point.distanceTo(m.lastSample) < m.spacing) return
        m.lastSample.copy(m.point)

        // Síla 0–1 podle rychlosti: pomalý pohyb = jemné zavlnění, rychlý = pořádné
        const speed = m.velocity.length()
        const strength = Math.min(speed / m.referenceSpeed, 1)
        // Směr (délka 1) × síla → do shaderu jako zw
        const dirX = speed > 0 ? (m.velocity.x / speed) * strength : 0
        const dirZ = speed > 0 ? (m.velocity.y / speed) * strength : 0

        // Kruhový buffer: přepisujeme nejstarší bod (index jede 0, 1, …, 15, 0, 1, …)
        const trail = u.uTrail!.value as THREE.Vector4[]
        const times = u.uTrailTime!.value as number[]
        trail[m.next]!.set(m.point.x, m.point.y, dirX, dirZ)
        times[m.next] = time
        m.next = (m.next + 1) % TRAIL_SIZE
    }
}

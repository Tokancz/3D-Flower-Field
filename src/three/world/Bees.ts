import * as THREE from 'three'
import type GUI from 'lil-gui'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import type { FlowerField } from './FlowerField'
import { getHillHeight } from './Hill'
import { Effects } from './Effects'

import { RULES } from '../Game'

// Víc včelek = víc trailů přepočítaných každý snímek → strop kvůli výkonu
const MAX_BEES = RULES.maxBees

// Sdílené nastavení všech včelek (GUI ho mění, včelky si ho čtou každý snímek)
const settings = {
    size: 0.5,          // velikost spritu (kytka je vysoká 2)
    speed: 2.2,          // rychlost letu (jednotky/s)
    steering: 2.5,       // jak ostře zatáčí (víc = míň plynulé oblouky)
    wobble: 0.8,         // kličkování do stran během letu
    hoverHeight: 0.25,   // jak vysoko nad květem se vznáší
    cruiseLift: 1.0,     // o kolik výš letí mezi kytkami (oblouk)
    hoverMin: 1.5,       // jak dlouho opyluje (s)
    hoverMax: 4.0,
    flightDistance: 5,   // jak daleko létá na další kytku
    // Polekání
    scareRadius: 2.5,    // jak blízko od květu musí myš projet
    scareSpeed: 0.2,     // jak rychle musí myš jet (0–1, 1 = "plná síla" vlny)
    fleeDistance: 12,    // jak daleko uletí
    panicBoost: 2.5,     // kolikrát rychleji letí v panice
    panicDuration: 2.5,  // za jak dlouho (s) panika opadne
    // AFK sázení: po opylení včelka občas odnese pyl na volné místo a tam ho upustí
    seedChance: 0.25,    // šance (0–1), že po opylení poletí sázet
    pollenFall: 1.4,     // rychlost pádu zrnka (jednotky/s)
    // Rozmnožování
    loveTime: 1.8,       // jak dlouho (s) spolu krouží, než se objeví nová včelka
    // Trail
    trailLife: 2.5,      // jak dlouho (s) trail zůstává
    trailSpacing: 0.08,  // vzdálenost mezi body trailu
    dashSize: 0.15,
    gapSize: 0.12,
    lineWidth: 2,        // v pixelech
    trailColor: '#55B0FF',
}

// Pomocné vektory: sdílené, aby se v update() nevytvářely nové objekty každý snímek
const _toTarget = new THREE.Vector3()
const _desired = new THREE.Vector3()
const _side = new THREE.Vector3()
const _camRight = new THREE.Vector3()
const _camUp = new THREE.Vector3()
const _up = new THREE.Vector3(0, 1, 0)
const _mouse = new THREE.Vector2()
const _trailColor = new THREE.Color()
const _mixed = new THREE.Color()
const _mid = new THREE.Vector3()
const _dir = new THREE.Vector3()

type TrailPoint = { x: number; y: number; z: number; time: number; distance: number }

// Malá žlutá tečka (kreslená do canvasu) → textura pro zrnka pylu
function createPollenTexture() {
    const size = 32
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')!
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
    gradient.addColorStop(0, '#fff6c2')
    gradient.addColorStop(0.45, '#ffd23f')
    gradient.addColorStop(1, 'rgba(255, 196, 0, 0)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, size, size)
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    return texture
}

type Grain = {
    sprite: THREE.Sprite
    velocity: THREE.Vector3
    rank: number    // kam se má zasadit kytka (-1 = jen ozdobné zrnko)
    phase: number
}

// Padající pyl: zrnka padají jako pírko, a když hlavní zrnko dopadne na zem, vyroste kytka
class Pollen {
    group = new THREE.Group()
    material: THREE.SpriteMaterial
    private grains: Grain[] = []
    private pool: THREE.Sprite[] = [] // sprity, co už dopadly → znovu použít, ne vytvářet nové

    constructor(private onLand: (rank: number) => void) {
        this.material = new THREE.SpriteMaterial({
            map: createPollenTexture(),
            transparent: true,
            depthWrite: false,
        })
    }

    // Upustit pyl z pozice včelky: jedno „sázecí“ zrnko + pár ozdobných
    drop(from: THREE.Vector3, rank: number) {
        for (let i = 0; i < 4; i++) {
            const sprite = this.pool.pop() ?? new THREE.Sprite(this.material)
            sprite.position.copy(from)
            sprite.position.y -= 0.1
            const size = i === 0 ? 0.12 : THREE.MathUtils.randFloat(0.05, 0.09)
            sprite.scale.set(size, size, 1)
            this.group.add(sprite)
            this.grains.push({
                sprite,
                velocity: new THREE.Vector3(
                    THREE.MathUtils.randFloatSpread(i === 0 ? 0 : 0.5),
                    -settings.pollenFall * (i === 0 ? 1 : THREE.MathUtils.randFloat(0.6, 1)),
                    THREE.MathUtils.randFloatSpread(i === 0 ? 0 : 0.5),
                ),
                rank: i === 0 ? rank : -1,
                phase: Math.random() * 10,
            })
        }
    }

    update(time: number, delta: number) {
        for (let i = this.grains.length - 1; i >= 0; i--) {
            const g = this.grains[i]!
            const p = g.sprite.position
            p.addScaledVector(g.velocity, delta)
            // Jemné kývání do stran jako padající pírko (hlavní zrnko jen málo → dopadne, kam má)
            const sway = g.rank >= 0 ? 0.05 : 0.25
            p.x += Math.sin(time * 4 + g.phase) * sway * delta
            p.z += Math.cos(time * 3 + g.phase) * sway * delta

            if (p.y > getHillHeight(p.x, p.z)) continue
            // Dopad
            if (g.rank >= 0) this.onLand(g.rank)
            this.group.remove(g.sprite)
            this.pool.push(g.sprite)
            this.grains.splice(i, 1)
        }
    }

    // Reset: zahodit padající zrnka (jinak by po resetu ještě zasadila kytku)
    clear() {
        for (const g of this.grains) {
            this.group.remove(g.sprite)
            this.pool.push(g.sprite)
        }
        this.grains = []
    }

    dispose() {
        this.material.map?.dispose()
        this.material.dispose()
    }
}

class Bee {
    sprite: THREE.Sprite
    trail: Line2
    pollenBall: THREE.Sprite // kulička pylu pod včelkou, když nese pyl
    private material: THREE.SpriteMaterial
    private trailMaterial: LineMaterial

    private position = new THREE.Vector3()
    private velocity = new THREE.Vector3()
    private target = new THREE.Vector3()   // květ, na který letí
    private state: 'fly' | 'hover' = 'fly'
    private hoverTimer = 0
    private phase = Math.random() * 100    // každá včelka kličkuje jinak
    private facing = -1                    // -1 = kouká doleva (jako obrázek), +1 = doprava
    private tilt = 0
    private panic = 0                      // 1 = právě se lekla, postupně klesá k 0
    private seedRank = -1                  // nese pyl na tohle místo (-1 = nenese)
    private visit: 'flower' | 'seed' | 'mate' = 'flower' // proč se právě vznáší
    // Rande s jinou včelkou: kam letí a jestli už tam je (řídí to Bees)
    mate: { point: THREE.Vector3; arrived: boolean } | null = null
    // 0 → 1: zjevení z obláčku (nafouknutí). Včelky z intra přiletí rovnou celé.
    appear = 1

    // Trail = historie pozic. "distance" = ujetá vzdálenost v tom bodě (tachometr)
    private trailPoints: TrailPoint[] = []
    private odometer = 0

    constructor(
        baseMaterial: THREE.SpriteMaterial,
        private flowers: FlowerField,
        start: THREE.Vector3,
        private background: THREE.Color, // trail do ní bledne
        private pollen: Pollen,
        private onPollinated: () => void,
    ) {
        this.pollenBall = new THREE.Sprite(pollen.material)
        this.pollenBall.scale.setScalar(0.1)
        this.pollenBall.visible = false
        // Každá včelka vlastní kopii materiálu → vlastní rotace (naklánění).
        this.material = baseMaterial.clone()
        // Vlastní kopie textur → každá včelka se může zrcadlit sama.
        // Obrázek se na GPU nahraje jen jednou, kopie sdílí stejný zdroj (texture.source).
        this.material.map = baseMaterial.map!.clone()
        this.material.alphaMap = baseMaterial.alphaMap!.clone()
        this.sprite = new THREE.Sprite(this.material)
        this.position.copy(start)
        this.flowers.getBloomNear(this.position, this.target, settings.flightDistance)

        this.trailMaterial = new LineMaterial({
            linewidth: settings.lineWidth,
            dashed: true,
            dashSize: settings.dashSize,
            gapSize: settings.gapSize,
            vertexColors: true, // barva po bodech → trail může blednout do pozadí
            fog: true,
        })
        this.trail = new Line2(new LineGeometry(), this.trailMaterial)
        this.trail.visible = false
        this.trail.frustumCulled = false // obal se mění každou chvíli, nevyplatí se počítat
    }

    // mouse = kde myš hrabe (x, z), brush = jak silně (0 = vůbec)
    update(time: number, delta: number, camera: THREE.Camera, mouse: THREE.Vector2, brush: number) {
        const S = settings
        const smooth = (rate: number) => 1 - Math.exp(-delta * rate)
        this.appear = Math.min(1, this.appear + delta / 0.6)
        if (this.mate) this.target.copy(this.mate.point)

        // Bod, kam míříme: nad květ. Dokud jsme daleko, letíme výš → oblouk přes kytky.
        _toTarget.copy(this.target).sub(this.position)
        const distance = _toTarget.length()
        _toTarget.y += S.hoverHeight + S.cruiseLift * THREE.MathUtils.smoothstep(distance, 0.5, 3)

        // ── Polekání ──
        // Jen u květu (opyluje nebo přistává) a jen když už není v panice
        const atFlower = this.state === 'hover' || distance < 1.5
        if (!this.mate && atFlower && this.panic < 0.3 && brush > S.scareSpeed) {
            const mouseToFlower = Math.hypot(this.target.x - mouse.x, this.target.z - mouse.y)
            if (mouseToFlower < S.scareRadius) this.scare(mouse)
        }
        // Panika plynule opadá (za panicDuration sekund je skoro na nule)
        this.panic *= Math.exp((-delta * 3) / S.panicDuration)

        if (this.state === 'fly') {
            // V panice rychleji a víc kličkuje
            const speed = S.speed * (1 + this.panic * (S.panicBoost - 1))
            const wobble = S.wobble * (1 + this.panic * 2)

            // Řízení (steering): "chci letět tímhle směrem" a rychlost se k tomu plynule stáčí
            const arrive = Math.min(1, distance / 1.5) // u květu zpomalit
            _desired.copy(_toTarget).normalize().multiplyScalar(speed * arrive)

            // Kličkování: přičíst sinus kolmo na směr letu
            _side.crossVectors(_desired, _up).normalize()
            _desired.addScaledVector(_side, Math.sin(time * (3 + this.panic * 5) + this.phase) * wobble * arrive)

            this.velocity.lerp(_desired, smooth(S.steering))

            if (distance < 0.3) {
                this.state = 'hover'
                if (this.mate) {
                    // Na randeti: čekat, dokud Bees neřekne konec
                    this.mate.arrived = true
                    this.visit = 'mate'
                    this.hoverTimer = Infinity
                } else if (this.seedRank >= 0) {
                    // Doletěla na volné místo → upustit pyl, chvilku počkat a letět dál
                    this.pollen.drop(this.position, this.seedRank)
                    this.seedRank = -1
                    this.visit = 'seed'
                    this.hoverTimer = THREE.MathUtils.randFloat(0.6, 1.2)
                } else {
                    this.visit = 'flower'
                    this.hoverTimer = THREE.MathUtils.randFloat(S.hoverMin, S.hoverMax)
                }
            }
        } else {
            // Opylování: zabrzdit a jemně kroužit nad květem
            _desired.set(
                Math.sin(time * 2 + this.phase) * 0.15,
                Math.sin(time * 3.1 + this.phase) * 0.05,
                Math.cos(time * 2 + this.phase) * 0.15,
            )
            _desired.add(_toTarget) // + táhnout zpátky nad květ
            this.velocity.lerp(_desired, smooth(4))

            this.hoverTimer -= delta
            if (this.hoverTimer <= 0) {
                // Dopylovala květ → Bees si to započítá (rozmnožování)
                if (this.visit === 'flower') this.onPollinated()
                // Po opylení občas odnést pyl na volné místo (AFK sázení)
                if (Math.random() < S.seedChance) {
                    this.seedRank = this.flowers.reserveSeedSpot(this.position, this.target)
                }
                if (this.seedRank < 0) this.flowers.getBloomNear(this.position, this.target, S.flightDistance)
                this.state = 'fly'
            }
        }

        this.position.addScaledVector(this.velocity, delta)

        // ── Sprite ──
        // Jemné poskakování nahoru-dolů (mávání křídly naznačené pohybem)
        this.sprite.position.copy(this.position)
        this.sprite.position.y += Math.sin(time * 18 + this.phase) * 0.02

        // Směr na OBRAZOVCE: vezmeme osy kamery (doprava, nahoru) a promítneme na ně rychlost
        _camRight.setFromMatrixColumn(camera.matrixWorld, 0)
        _camUp.setFromMatrixColumn(camera.matrixWorld, 1)
        const screenX = this.velocity.dot(_camRight)
        const screenY = this.velocity.dot(_camUp)

        // Překlopení: facing jede plynule z -1 na +1 → scale.x projde nulou = "otočení listu papíru"
        if (Math.abs(screenX) > 0.15) {
            const wanted = Math.sign(screenX)
            const step = delta * 6 // celé otočení ≈ 0.33 s
            this.facing += THREE.MathUtils.clamp(wanted - this.facing, -step, step)
        }
        // Šířka = |facing| → při otáčení se zúží na nulu a zase roztáhne
        // appear: z mraku se „nafoukne“ s lehkým přestřelením (back out)
        const a = Math.max(this.appear, 0) - 1
        const pop = 1 + 2.70158 * a * a * a + 1.70158 * a * a
        const size = S.size * Math.max(pop, 0.001)
        this.sprite.scale.set(Math.max(Math.abs(this.facing), 0.02) * size, size, 1)
        // Obrázek kouká doleva → když letí doprava (facing > 0), zrcadlit texturu.
        // Záporné scale.x u Spritu nefunguje (Three.js bere jen velikost), proto přes UV:
        // repeat -1 = čti obrázek pozpátku, offset 1 = začni od pravého okraje.
        const mirrored = this.facing > 0
        for (const tex of [this.material.map!, this.material.alphaMap!]) {
            tex.repeat.x = mirrored ? -1 : 1
            tex.offset.x = mirrored ? 1 : 0
        }

        // Naklonění: letí nahoru → špička nahoru. Vynásobit facing, protože zrcadlení otočí smysl.
        const wantedTilt = THREE.MathUtils.clamp(screenY * 0.25, -0.5, 0.5) * this.facing
        this.tilt += (wantedTilt - this.tilt) * smooth(6)
        this.material.rotation = this.tilt

        // Kulička pylu visí pod včelkou
        this.pollenBall.visible = this.seedRank >= 0
        if (this.pollenBall.visible) {
            this.pollenBall.position.copy(this.sprite.position)
            this.pollenBall.position.y -= S.size * 0.3
        }

        this.updateTrail(time)
    }

    // Může jít na rande? (nenese pyl, není polekaná, už je celá)
    get available() {
        return !this.mate && this.seedRank < 0 && this.panic < 0.3 && this.appear >= 1
    }

    get pos() {
        return this.position
    }

    // Konec randeti → zpátky ke kytkám
    endMate() {
        this.mate = null
        this.visit = 'mate'
        this.state = 'hover'
        this.hoverTimer = 0
    }

    private scare(mouse: THREE.Vector2) {
        const S = settings
        this.panic = 1
        this.state = 'fly'
        // Polekaná včelka pyl nedonese → místo uvolnit
        if (this.seedRank >= 0) {
            this.flowers.releaseSeedSpot(this.seedRank)
            this.seedRank = -1
        }

        // Nový cíl daleko, pokud možno na opačné straně než kurzor
        this.flowers.getBloomNear(this.position, this.target, S.fleeDistance, mouse)

        // "Kopanec": okamžitě vyletět nahoru a pryč od kurzoru.
        // Přičítáme přímo k rychlosti → steering ho pak plynule stočí k novému cíli.
        let awayX = this.position.x - mouse.x
        let awayZ = this.position.z - mouse.y
        const length = Math.hypot(awayX, awayZ) || 1 // || 1 = ochrana před dělením nulou
        awayX /= length
        awayZ /= length
        this.velocity.x += awayX * 4
        this.velocity.z += awayZ * 4
        this.velocity.y += 3
    }

    private updateTrail(time: number) {
        const S = settings
        let changed = false

        // Přidat bod, když včelka uletěla dost daleko od posledního
        const last = this.trailPoints[this.trailPoints.length - 1]
        const p = this.position
        const step = last ? Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) : 0
        if (!last || step > S.trailSpacing) {
            this.odometer += step
            this.trailPoints.push({ x: p.x, y: p.y, z: p.z, time, distance: this.odometer })
            changed = true
        }

        // Odebrat staré body → trail se sám "dojídá" i když včelka stojí
        while (this.trailPoints.length > 0 && time - this.trailPoints[0]!.time > S.trailLife) {
            this.trailPoints.shift()
            changed = true
        }

        if (!changed) return

        const count = this.trailPoints.length
        this.trail.visible = count >= 2
        if (count < 2) return

        const positions = new Float32Array(count * 3)
        const colors = new Float32Array(count * 3)
        _trailColor.set(S.trailColor)

        this.trailPoints.forEach((pt, i) => {
            positions.set([pt.x, pt.y, pt.z], i * 3)
            // Nejstarší bod (i = 0) = barva pozadí, nejnovější = barva trailu → "bledne"
            const t = i / (count - 1)
            _mixed.lerpColors(this.background, _trailColor, t)
            colors.set([_mixed.r, _mixed.g, _mixed.b], i * 3)
        })

        // LineGeometry neumí měnit počet bodů → nová geometrie, stará se uvolní z GPU
        const geometry = new LineGeometry()
        geometry.setPositions(positions)
        geometry.setColors(colors)
        this.trail.geometry.dispose()
        this.trail.geometry = geometry
        this.trail.computeLineDistances()

        // computeLineDistances() měří od NEJSTARŠÍHO bodu. Ten se ale pořád posouvá,
        // takže by čárky "ujížděly". Posunutím o tachometr prvního bodu zůstanou čárky
        // přilepené ve světě – jako vyšlapaná cestička.
        this.trailMaterial.dashOffset = this.trailPoints[0]!.distance
        this.trailMaterial.dashSize = S.dashSize
        this.trailMaterial.gapSize = S.gapSize
        this.trailMaterial.linewidth = S.lineWidth
    }

    dispose() {
        this.material.map?.dispose()
        this.material.alphaMap?.dispose()
        this.material.dispose()
        this.trail.geometry.dispose()
        this.trailMaterial.dispose()
    }
}

export class Bees {
    group = new THREE.Group()
    private bees: Bee[] = []
    private baseMaterial: THREE.SpriteMaterial
    private pollen: Pollen
    private effects: Effects
    private background: THREE.Color
    // Experience sem dá, co se má stát, když pyl dopadne (zasadit kytku + uložit)
    onPollinate: (rank: number) => void = () => {}
    // Včelka dopylovala květ (počítá se pro rozmnožování)
    onPollinated: () => void = () => {}
    // Narodila se nová včelka (z randeti)
    onBirth: () => void = () => {}

    // Probíhající rande dvou včelek
    private love: { a: Bee; b: Bee; point: THREE.Vector3; time: number; together: number; nextHeart: number } | null = null

    private shown = false

    constructor(count: number, private flowers: FlowerField, background: THREE.Color, loadingManager?: THREE.LoadingManager) {
        // Schované, dokud je intro nezavolá přes show().
        // (Textury načítá společný manager z Experience → intro začne, až je všechno načtené.)
        this.group.visible = false
        const loader = new THREE.TextureLoader(loadingManager)
        const map = loader.load(import.meta.env.BASE_URL + 'textures/bee/Bee_500px_Albedo.png')
        map.colorSpace = THREE.SRGBColorSpace
        const alphaMap = loader.load(import.meta.env.BASE_URL + 'textures/bee/Bee_500px_Alpha.png')

        this.baseMaterial = new THREE.SpriteMaterial({
            map,
            alphaMap,
            alphaTest: 0.5, // jako u kytek: průhledné pixely zahodit, ostré okraje
        })

        this.background = background
        this.effects = new Effects(loadingManager) // mrak se načítá s ostatními texturami
        this.pollen = new Pollen((rank) => this.onPollinate(rank))
        this.group.add(this.pollen.group, this.effects.group)

        // Uložené včelky: start vysoko za okrajem kopce → po show() přiletí "zvenku"
        const start = new THREE.Vector3()
        for (let i = 0; i < Math.min(count, MAX_BEES); i++) {
            const angle = Math.random() * Math.PI * 2
            start.set(Math.cos(angle) * 22, THREE.MathUtils.randFloat(5, 9), Math.sin(angle) * 22)
            this.addBee(start)
        }
    }

    // Reset postupu: všechny včelky pryč (a s nimi rande i pyl ve vzduchu)
    clear() {
        for (const bee of this.bees) {
            this.group.remove(bee.sprite, bee.trail, bee.pollenBall)
            bee.dispose()
        }
        this.bees = []
        this.love = null
        this.pollen.clear()
    }

    get count() {
        return this.bees.length
    }

    get isLoving() {
        return this.love !== null
    }

    private addBee(start: THREE.Vector3) {
        const bee = new Bee(this.baseMaterial, this.flowers, start, this.background, this.pollen, () => this.onPollinated())
        this.bees.push(bee)
        this.group.add(bee.sprite, bee.trail, bee.pollenBall)
        return bee
    }

    // Nová včelka se zjeví z mraku. Bez `at` = nad náhodnou zasazenou kytkou.
    spawn(at?: THREE.Vector3) {
        if (this.bees.length >= MAX_BEES) return false
        const point = at?.clone() ?? this.flowers.getBloomNear(_mid.set(0, 0, 0), new THREE.Vector3(), 3)
        if (!at) point.y += 2.2 // nad kytky, ať mrak nezakrývají
        this.effects.cloud(point)
        const bee = this.addBee(point)
        // Záporné appear = zpoždění: včelka se „vylíhne“, až se mrak začne rozplývat (~0,5 s)
        bee.appear = -0.8
        return true
    }

    // Dvě volné včelky si dají rande. Vrátí false, když nejsou dvě volné (nebo už jedno běží).
    startLove() {
        if (this.love || this.bees.length >= MAX_BEES) return false
        const free = this.bees.filter((b) => b.available)
        if (free.length < 2) return false
        const a = free.splice(Math.floor(Math.random() * free.length), 1)[0]!
        // Partnera vybrat nejbližšího → nebudou letět přes celý kopec
        free.sort((x, y) => x.pos.distanceTo(a.pos) - y.pos.distanceTo(a.pos))
        const b = free[0]!

        // Místo schůzky: nad zasazenou kytkou co nejblíž půli cesty mezi nimi
        // (ne přímo v půlce – ta může být mimo zahradu, třeba když včelky zrovna přilétají)
        _mid.addVectors(a.pos, b.pos).multiplyScalar(0.5)
        const point = this.flowers.getBloomNear(_mid, new THREE.Vector3(), 0)
        point.y += 0.9
        // Každá z jedné strany → budou se k sobě „dívat“
        _dir.subVectors(b.pos, a.pos).setY(0)
        if (_dir.lengthSq() < 1e-6) _dir.set(1, 0, 0)
        _dir.normalize().multiplyScalar(0.22)
        a.mate = { point: point.clone().sub(_dir), arrived: false }
        b.mate = { point: point.clone().add(_dir), arrived: false }
        this.love = { a, b, point, time: 0, together: 0, nextHeart: 0 }
        return true
    }

    private updateLove(delta: number) {
        const love = this.love
        if (!love) return
        love.time += delta
        const together = love.a.mate!.arrived && love.b.mate!.arrived
        if (together) {
            love.together += delta
            love.nextHeart -= delta
            if (love.nextHeart <= 0) {
                this.effects.hearts(love.point, love.together < 0.1 ? 8 : 2)
                love.nextHeart = 0.3
            }
        }

        const done = love.together >= settings.loveTime
        // Pojistka: kdyby se k sobě nedostaly (zaseklá včelka), vzdát to
        if (!done && love.time < 15) return

        love.a.endMate()
        love.b.endMate()
        this.love = null
        // Mrak kousek nad místem rande → nezapadne do kytek
        if (done && this.spawn(love.point.clone().setY(love.point.y + 0.5))) this.onBirth()
    }

    // Zavolá intro → včelky se objeví a začnou létat
    show() {
        this.shown = true
        this.group.visible = true
    }

    update(time: number, delta: number, camera: THREE.Camera) {
        if (!this.shown) return // schované včelky nelétají → po show() startují zvenku
        // Ochrana: po přepnutí záložky může být delta obří → včelky by "teleportovaly"
        const dt = Math.min(delta, 1 / 20)
        // Kde myš hrabe – zjistit JEDNOU za snímek, ne pro každou včelku zvlášť
        const brush = this.flowers.getMouseBrush(_mouse)
        for (const bee of this.bees) bee.update(time, dt, camera, _mouse, brush)
        this.updateLove(dt)
        this.pollen.update(time, dt)
        this.effects.update(time, dt)
    }

    setupGui(gui: GUI) {
        const folder = gui.addFolder('Včelky')
        folder.add(settings, 'size', 0.1, 1, 0.01).name('velikost')
        folder.add(settings, 'speed', 0.5, 6, 0.1).name('rychlost')
        folder.add(settings, 'steering', 0.5, 8, 0.1).name('zatáčení')
        folder.add(settings, 'wobble', 0, 3, 0.05).name('kličkování')
        folder.add(settings, 'cruiseLift', 0, 3, 0.05).name('výška letu')
        folder.add(settings, 'flightDistance', 1, 15, 0.5).name('vzdálenost letu')
        folder.add(settings, 'hoverMin', 0, 5, 0.1).name('opylování min (s)')
        folder.add(settings, 'hoverMax', 0, 10, 0.1).name('opylování max (s)')

        folder.add(settings, 'seedChance', 0, 1, 0.01).name('šance sázet (AFK)')
        folder.add(settings, 'pollenFall', 0.2, 5, 0.1).name('pád pylu')
        folder.add(settings, 'loveTime', 0.3, 5, 0.1).name('rande (s)')
        folder.add({ spawn: () => this.spawn() }, 'spawn').name('+ včelka (mrak)')
        folder.add({ love: () => this.startLove() }, 'love').name('rande')

        const scare = folder.addFolder('Polekání')
        scare.add(settings, 'scareRadius', 0.5, 6, 0.1).name('dosah myši')
        scare.add(settings, 'scareSpeed', 0, 1, 0.01).name('citlivost (min. rychlost)')
        scare.add(settings, 'fleeDistance', 3, 25, 0.5).name('jak daleko uletí')
        scare.add(settings, 'panicBoost', 1, 5, 0.1).name('zrychlení v panice')
        scare.add(settings, 'panicDuration', 0.5, 6, 0.1).name('délka paniky (s)')

        const trail = folder.addFolder('Trail')
        trail.add(settings, 'trailLife', 0.2, 8, 0.1).name('délka (s)')
        trail.add(settings, 'dashSize', 0.01, 1, 0.01).name('čárka')
        trail.add(settings, 'gapSize', 0.01, 1, 0.01).name('mezera')
        trail.add(settings, 'lineWidth', 0.5, 8, 0.5).name('tloušťka (px)')
        trail.addColor(settings, 'trailColor').name('barva')
        folder.close()
    }

    dispose() {
        this.bees.forEach((b) => b.dispose())
        this.pollen.dispose()
        this.effects.dispose()
        this.baseMaterial.map?.dispose()
        this.baseMaterial.alphaMap?.dispose()
        this.baseMaterial.dispose()
    }
}

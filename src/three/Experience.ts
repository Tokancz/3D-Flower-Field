import * as THREE from 'three'
import CameraControls from 'camera-controls'
import { Hill } from './world/Hill'
import { FlowerField } from './world/FlowerField'
import { Bees } from './world/Bees'
import { Dust } from './world/Dust'
import Stats from 'stats.js'
import GUI from 'lil-gui'
import type { Timeline } from 'animejs'
import { createIntro } from './Intro'
import { RULES, breedTarget, clearGame, loadGame, nextBeeAt, saveGame, simulateAway, type GameState } from './Game'

CameraControls.install({ THREE })

export type PlantSource = 'click' | 'bee' | 'other'

// Stav včelek pro UI
export type BeeStatus = {
    bees: number
    nextBeeAt: number | null // první dvě včelky přiletí při tomhle počtu kytek
    breed: number            // 0–1: jak blízko je další rande (od 2 včelek)
}

// Hlášky pro hráče (texty skládá Vue, tady jen co se stalo)
export type GameEvent =
    | { type: 'away'; flowers: number; bees: number }
    | { type: 'firstBee' }
    | { type: 'secondBee' }
    | { type: 'birth'; bees: number }

export type ExperienceOptions = {
    onTitle?: () => void
    onReady?: () => void                                   // intro skončilo → hra běží
    // source: kdo kytku zasadil → UI ukáže „+1“ jinak pro klik a pro včelku
    onPlantedChange?: (planted: number, total: number, source: PlantSource) => void
    onBeesChange?: (status: BeeStatus) => void
    onEvent?: (event: GameEvent) => void
}

export class Experience {
    private renderer: THREE.WebGLRenderer
    private scene = new THREE.Scene()
    private camera: THREE.PerspectiveCamera
    private controls: CameraControls
    private clock = new THREE.Clock()
    private resizeObserver: ResizeObserver
    private keys = new Set<string>()
    // FPS měřák: stejně jako GUI jen při vývoji
    private stats: Stats | null = import.meta.env.DEV ? new Stats() : null
    // Debug panel: jen při vývoji (npm run dev). V buildu pro web zmizí.
    private gui: GUI | null = import.meta.env.DEV ? new GUI({ title: 'Debug' }) : null
    private flowerField: FlowerField
    private bees: Bees
    private dust: Dust
    private hill: Hill
    private raycaster = new THREE.Raycaster()
    private pointer = new THREE.Vector2()
    private pointerInside = false
    private pointerTravel = 0

    private intro: Timeline
    private introStarted = false // textury načtené, intro běží
    private introPlaying = true
    private game: GameState = loadGame()
    private loadedAt = Date.now() // intro se do nepřítomnosti nepočítá → dopočet jen do načtení
    private hiddenAt = 0          // kdy se záložka schovala (rAF pak neběží → včelky stojí)
    private lastAutosave = 0
    // Klik vs. tažení: kde a kdy bylo tlačítko stisknuté
    private pressX = 0
    private pressY = 0
    private pressTime = 0

    constructor(
        private container: HTMLElement,
        // Callbacky ven z 3D světa → Vue (třeba „teď ukaž nadpis“)
        private options: ExperienceOptions = {},
    ) {
        // Renderer
        this.renderer = new THREE.WebGLRenderer({ antialias: true })
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
        container.appendChild(this.renderer.domElement)

        if (this.stats) document.body.appendChild(this.stats.dom)

        // Pozadí + mlha stejné barvy → vzdálené věci se rozplynou
        const bg = new THREE.Color('#EEFAFF')
        this.scene.background = bg

        const fog = new THREE.Fog(bg, 30, 60)
        this.scene.fog = fog

        // Kamera
        this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200)
        this.camera.position.set(0, 8, 24)

        // Ovládání kamery
        this.controls = new CameraControls(this.camera, this.renderer.domElement)
        this.controls.mouseButtons.middle = CameraControls.ACTION.TRUCK // pan prostředním
        this.controls.minDistance = 5
        this.controls.maxDistance = 40
        this.controls.maxPolarAngle = Math.PI * 0.45
        this.controls.smoothTime = 0.4

        // Svět
        this.hill = new Hill()
        this.scene.add(this.hill.mesh)

        //FlowerAtlas
        // Jeden LoadingManager pro všechny textury → onLoad = všechno načtené → spustit intro
        const loadingManager = new THREE.LoadingManager(() => {
            this.introStarted = true
            this.intro.play()
        })

        this.flowerField = new FlowerField(15000, fog, loadingManager)
        this.scene.add(this.flowerField.group)
        // Uložený postup (nebo 1 kytka na vršku při prvním spuštění)
        this.flowerField.setPlanted(this.game.planted)
        this.emitPlanted('other')

        // Včelky potřebují kytky (kam létat) a pozadí (do čeho bledne trail).
        // Na začátku žádná – přibývají s kytkami a pak se množí.
        this.bees = new Bees(this.game.bees, this.flowerField, bg, loadingManager)
        this.scene.add(this.bees.group)
        // Pyl od včelky dopadl na zem → tam vyroste kytka (AFK sázení)
        this.bees.onPollinate = (rank) => {
            if (this.flowerField.plantRank(rank)) this.save('bee')
        }
        this.bees.onPollinated = this.onPollinated
        this.bees.onBirth = () => {
            this.game.pollinations = 0
            this.save()
            this.emitBees()
            this.options.onEvent?.({ type: 'birth', bees: this.bees.count })
        }
        this.emitBees()

        this.dust = new Dust(600, fog)
        this.scene.add(this.dust.points)

        // Každý objekt si do GUI přidá vlastní složku
        if (this.gui) {
            this.flowerField.setupGui(this.gui)
            this.bees.setupGui(this.gui)
            this.dust.setupGui(this.gui)
            const game = this.gui.addFolder('Hra')
            game.add({ plant100: () => this.plantMany(100) }, 'plant100').name('+100 kytek')
            game.add({ plant1000: () => this.plantMany(1000) }, 'plant1000').name('+1000 kytek')
            game.add({ away: () => this.catchUp(3600) }, 'away').name('⏩ dopočet 1 h')
            game.add({ reset: () => this.resetProgress() }, 'reset').name('🔄 reset progressu')
            game.add({ reset: () => this.resetGame() }, 'reset').name('reset hry (reload)')
            this.gui.add(fog, 'near', 0, 100, 1).name('mlha od')
            this.gui.add(fog, 'far', 0, 150, 1).name('mlha do')
        }

        // Intro: během něj kamera neposlouchá uživatele
        this.controls.enabled = false
        this.intro = createIntro({
            controls: this.controls,
            flowerField: this.flowerField,
            dust: this.dust,
            bees: this.bees,
            onTitle: () => this.options.onTitle?.(),
            onComplete: () => {
                // Při přeskočení (complete) radši znovu: show() i nadpis jsou bezpečné volat 2×
                this.bees.show()
                this.options.onTitle?.()
                this.flowerField.enterGame()
                this.flowerField.growth = 0
                if (!this.introPlaying) return // onComplete jen jednou
                this.introPlaying = false
                this.controls.enabled = true
                this.options.onReady?.()
                // Hra běží: dopočítat, co se dělo, když byla zavřená, a pustit první včelky
                this.catchUp((this.loadedAt - this.game.lastSeen) / 1000)
                this.checkBeeArrivals()
            },
        })

        // Resize – sledujeme kontejner, ne okno
        this.resizeObserver = new ResizeObserver(this.resize)
        this.resizeObserver.observe(container)
        this.resize()

        // Klávesy
        window.addEventListener('keydown', this.onKeyDown)
        window.addEventListener('keyup', this.onKeyUp)
        this.renderer.domElement.addEventListener('pointermove', this.onPointerMove)
        this.renderer.domElement.addEventListener('pointerleave', this.onPointerLeave)
        this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown)
        document.addEventListener('visibilitychange', this.onVisibilityChange)
        window.addEventListener('pagehide', this.onPageHide)
        this.renderer.domElement.addEventListener('pointerup', this.onPointerUp)

        // Render loop
        this.renderer.setAnimationLoop(this.tick)
    }

    private resize = () => {
        const { clientWidth: w, clientHeight: h } = this.container
        this.camera.aspect = w / h
        this.camera.updateProjectionMatrix()
        this.renderer.setSize(w, h)
    }

    private onKeyDown = (e: KeyboardEvent) => {
        // Mezerník = zasadit (klávesnicí taky). Během intra ho skipIntro „sní“.
        // (na fokusovaném tlačítku mezerník patří tlačítku)
        if (e.code === 'Space' && !this.introPlaying && !(e.target instanceof HTMLButtonElement)) {
            e.preventDefault()
            this.plant()
        }
        this.skipIntro()
        this.keys.add(e.code)
    }

    private onPointerDown = (e: PointerEvent) => {
        this.pressX = e.clientX
        this.pressY = e.clientY
        this.pressTime = performance.now()
        this.skipIntro()
    }

    // Krátký klik levým tlačítkem bez pohybu = zasadit. Tažení = otáčení kamery → nic.
    private onPointerUp = (e: PointerEvent) => {
        if (this.introPlaying || e.button !== 0) return
        const moved = Math.hypot(e.clientX - this.pressX, e.clientY - this.pressY)
        const held = performance.now() - this.pressTime
        if (moved < 6 && held < 400) this.plant()
    }

    // ── Hra ──

    private plant() {
        if (this.flowerField.plant()) this.save('click')
    }

    private plantMany(count: number) {
        this.flowerField.plantMany(count, 1.5)
        this.save()
    }

    // Reset bez reloadu: 1 kytka na vršku, žádné včelky, nové hranice pro první dvě včelky
    private resetProgress() {
        this.bees.clear()
        this.flowerField.setPlanted(1)
        clearGame()
        this.game = loadGame()
        this.save()
        this.emitBees()
    }

    private resetGame() {
        clearGame()
        window.removeEventListener('pagehide', this.onPageHide) // jinak by se při reloadu znovu uložilo
        location.reload()
    }

    private save(source: PlantSource = 'other') {
        this.game.planted = this.flowerField.planted
        this.game.bees = this.bees.count
        saveGame(this.game)
        this.lastAutosave = performance.now()
        this.emitPlanted(source)
        this.checkBeeArrivals() // (volá save() jen když přiletí včelka → rekurze skončí)
    }

    // ── Včelky ──

    // První dvě včelky přiletí samy, až je dost kytek (z obláčku)
    private checkBeeArrivals() {
        if (this.introPlaying) return
        const at = nextBeeAt(this.game, this.bees.count)
        if (at === null || this.flowerField.planted < at) return
        if (!this.bees.spawn()) return
        this.options.onEvent?.({ type: this.bees.count === 1 ? 'firstBee' : 'secondBee' })
        this.save()
        this.emitBees()
    }

    // Včelka dopylovala květ → po dost opyleních si dvě dají rande a přibude včelka
    private onPollinated = () => {
        const bees = this.bees.count
        if (bees >= RULES.maxBees) return // plný úl
        this.game.pollinations++
        if (bees >= 2 && bees < RULES.maxBees && this.game.pollinations >= breedTarget(bees)) {
            this.bees.startLove() // když teď nejsou dvě volné, zkusí se to při dalším opylení
        }
        this.emitBees()
    }

    private emitBees() {
        const bees = this.bees.count
        this.options.onBeesChange?.({
            bees,
            nextBeeAt: nextBeeAt(this.game, bees),
            breed: bees >= 2 && bees < RULES.maxBees ? Math.min(1, this.game.pollinations / breedTarget(bees)) : 0,
        })
    }

    // ── Dopočet za nepřítomnost ──

    private catchUp(seconds: number) {
        if (seconds < RULES.minAwaySeconds) return
        const result = simulateAway(this.game, this.bees.count, this.flowerField.total, seconds)
        // Nové kytky vyrostou vlnou od středu ven (čím víc, tím delší vlna, max 4 s)
        const flowers = this.flowerField.plantMany(result.flowers, Math.min(4, 0.5 + result.flowers * 0.01))
        for (let i = 0; i < result.bees; i++) this.bees.spawn()
        this.game.pollinations = result.pollinations
        this.save()
        this.emitBees()
        if (flowers > 0 || result.bees > 0) {
            this.options.onEvent?.({ type: 'away', flowers, bees: result.bees })
        }
    }

    // Záložka schovaná → prohlížeč zastaví vykreslování, včelky stojí.
    // Po návratu dopočítat, co by stihly.
    private onVisibilityChange = () => {
        // Během intra neukládat – přepsal by se čas, od kterého se dopočítává po načtení
        if (this.introPlaying) return
        if (document.hidden) {
            this.hiddenAt = Date.now()
            this.save()
        } else if (this.hiddenAt) {
            this.catchUp((Date.now() - this.hiddenAt) / 1000)
            this.hiddenAt = 0
        }
    }

    // Zavírání stránky → uložit čas, od kdy se má dopočítávat
    private onPageHide = () => {
        if (!this.introPlaying) this.save()
    }

    private emitPlanted(source: PlantSource) {
        this.options.onPlantedChange?.(this.flowerField.planted, this.flowerField.total, source)
    }

    // Klik nebo klávesa během intra → přeskočit na konec (netrpěliví uživatelé 🙂)
    private skipIntro = () => {
        // Jen když už běží – během načítání není co přeskakovat
        if (this.introStarted && this.introPlaying) this.intro.complete()
    }
    private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code)
    private onPointerMove = (e: PointerEvent) => {
        // Převod pixelů na souřadnice, které chce Raycaster:
        // levý okraj = -1, pravý = +1, dole = -1, nahoře = +1
        const rect = this.renderer.domElement.getBoundingClientRect()
        this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
        this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
        this.pointerInside = true
        // Pohyb s drženým tlačítkem = ovládání kamery → nepočítat
        if (e.buttons === 0) {
        // movementX/Y = o kolik pixelů se myš pohnula od minulé události.
        // Dělíme šířkou canvasu, aby to bylo stejné na malém i velkém monitoru.
        this.pointerTravel += Math.hypot(e.movementX, e.movementY) / rect.width
        }
    }

    private onPointerLeave = () => {
        this.pointerInside = false
    }

    private tick = () => {
        this.stats?.begin()
        const delta = this.clock.getDelta()

        // WASD (ne během intra – kameru teď řídí Anime.js)
        const speed = this.introPlaying ? 0 : 10 * delta
        if (this.keys.has('KeyW')) this.controls.forward(speed, true)
        if (this.keys.has('KeyS')) this.controls.forward(-speed, true)
        if (this.keys.has('KeyA')) this.controls.truck(-speed, 0, true)
        if (this.keys.has('KeyD')) this.controls.truck(speed, 0, true)

        this.controls.update(delta)

        // Pojistka: uložit čas každých 10 s (kdyby prohlížeč spadl a pagehide nepřišel)
        if (!this.introPlaying && performance.now() - this.lastAutosave > 10000) this.save()

        let hit: THREE.Vector3 | null = null
        if (this.pointerInside) {
        this.raycaster.setFromCamera(this.pointer, this.camera)
        const hits = this.raycaster.intersectObject(this.hill.mesh)
        hit = hits[0]?.point ?? null // první zásah, nebo null když paprsek kopec minul
        }
        // Rychlost = vzdálenost / čas → "kolik šířek obrazovky za sekundu"
        const pointerSpeed = delta > 0 ? this.pointerTravel / delta : 0
        this.pointerTravel = 0 // vynulovat pro další snímek

        this.flowerField.setMouse(hit, pointerSpeed)

        this.flowerField.update(this.clock.elapsedTime, delta)
        this.bees.update(this.clock.elapsedTime, delta, this.camera)
        this.dust.update(this.clock.elapsedTime)
        this.renderer.render(this.scene, this.camera)
        this.stats?.end()
    }

    dispose() {
        this.renderer.setAnimationLoop(null)
        this.resizeObserver.disconnect()
        window.removeEventListener('keydown', this.onKeyDown)
        window.removeEventListener('keyup', this.onKeyUp)
        this.controls.dispose()
        this.stats?.dom.remove()
        this.gui?.destroy()
        this.bees.dispose()
        this.dust.dispose()
        this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove)
        this.renderer.domElement.removeEventListener('pointerleave', this.onPointerLeave)
        this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown)
        document.removeEventListener('visibilitychange', this.onVisibilityChange)
        window.removeEventListener('pagehide', this.onPageHide)
        this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp)
        this.intro.cancel()

        // Uvolnit paměť GPU
        this.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose()
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
            mats.forEach((m) => m.dispose())
        }
        })
        this.renderer.dispose()
        this.renderer.domElement.remove()
    }
}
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

CameraControls.install({ THREE })

// Kam se ukládá postup hry (přežije zavření prohlížeče)
const SAVE_KEY = 'flower-oasis:planted'

function loadPlanted() {
    try {
        return Number(localStorage.getItem(SAVE_KEY)) || 1
    } catch {
        return 1
    }
}

export type PlantSource = 'click' | 'bee' | 'other'

export type ExperienceOptions = {
    onTitle?: () => void
    onReady?: () => void                                   // intro skončilo → hra běží
    // source: kdo kytku zasadil → UI ukáže „+1“ jinak pro klik a pro včelku
    onPlantedChange?: (planted: number, total: number, source: PlantSource) => void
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
        this.flowerField.setPlanted(loadPlanted())
        this.emitPlanted('other')

        // Včelky potřebují kytky (kam létat) a pozadí (do čeho bledne trail)
        this.bees = new Bees(10, this.flowerField, bg, loadingManager)
        this.scene.add(this.bees.group)
        // Pyl od včelky dopadl na zem → tam vyroste kytka (AFK sázení)
        this.bees.onPollinate = (rank) => {
            if (this.flowerField.plantRank(rank)) this.save('bee')
        }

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
            game.add({ reset: () => this.setPlanted(1) }, 'reset').name('reset postupu')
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
                this.introPlaying = false
                this.controls.enabled = true
                this.options.onReady?.()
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
        for (let i = 0; i < count; i++) this.flowerField.plant()
        this.save()
    }

    private setPlanted(count: number) {
        this.flowerField.setPlanted(count)
        this.save()
    }

    private save(source: PlantSource = 'other') {
        try {
            localStorage.setItem(SAVE_KEY, String(this.flowerField.planted))
        } catch {
            // Soukromý režim / zakázané úložiště → hraje se dál, jen bez uložení
        }
        this.emitPlanted(source)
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
import * as THREE from 'three'

// Jednoduché částice ze spritů: mrak (spawn včelky) a srdíčka (včelky se mají rády).
// Každá částice má vlastní kopii materiálu → vlastní průhlednost. Textura je sdílená.

type Particle = {
    sprite: THREE.Sprite
    material: THREE.SpriteMaterial
    velocity: THREE.Vector3
    age: number
    life: number
    sizeFrom: number
    sizeTo: number
    aspect: number  // šířka / výška (mrak je širší než vysoký)
    pop: boolean    // true = naroste s přestřelením (back out), false = plynule (out cubic)
    fadeFrom: number // od jaké části života (0–1) začne mizet
    drag: number    // jak rychle se zpomaluje (0 = vůbec)
    lift: number    // stoupání (+) / klesání (−) za sekundu²
    wobble: number  // kývání do stran (srdíčka)
    phase: number
}

type ParticleOptions = Omit<Particle, 'sprite' | 'material' | 'age'>

// Srdíčko ze dvou Bézierových křivek (kreslené do canvasu)
function createHeartTexture() {
    const s = 64
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = s
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ff5c8a'
    ctx.beginPath()
    ctx.moveTo(s / 2, s * 0.85)
    ctx.bezierCurveTo(s * 0.05, s * 0.55, s * 0.1, s * 0.12, s / 2, s * 0.3)
    ctx.bezierCurveTo(s * 0.9, s * 0.12, s * 0.95, s * 0.55, s / 2, s * 0.85)
    ctx.fill()
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    return texture
}

const CLOUD_ASPECT = 576 / 391 // rozměry obrázku mraku

export class Effects {
    group = new THREE.Group()
    private particles: Particle[] = []
    // Sprity, které dožily → znovu použít (klíč = materiál „vzor“, ze kterého se klonují)
    private pool = new Map<THREE.SpriteMaterial, { sprite: THREE.Sprite; material: THREE.SpriteMaterial }[]>()
    private heartMaterial: THREE.SpriteMaterial
    private cloudMaterial: THREE.SpriteMaterial

    constructor(loadingManager?: THREE.LoadingManager) {
        this.heartMaterial = new THREE.SpriteMaterial({
            map: createHeartTexture(),
            transparent: true,
            depthWrite: false,
        })

        // Mrak: barva + černobílá maska průhlednosti (stejně jako kytky a včelky)
        const loader = new THREE.TextureLoader(loadingManager)
        const map = loader.load(import.meta.env.BASE_URL + 'textures/cloud/Cloud_albedo.png')
        map.colorSpace = THREE.SRGBColorSpace
        const alphaMap = loader.load(import.meta.env.BASE_URL + 'textures/cloud/Cloud_alpha.png')
        this.cloudMaterial = new THREE.SpriteMaterial({
            map,
            alphaMap,
            // transparent (ne alphaTest) → mrak může plynule mizet přes opacity
            transparent: true,
            depthWrite: false,
        })
    }

    private spawn(base: THREE.SpriteMaterial, at: THREE.Vector3, p: ParticleOptions) {
        const free = this.pool.get(base)?.pop()
        const material = free?.material ?? base.clone()
        const sprite = free?.sprite ?? new THREE.Sprite(material)
        sprite.userData.base = base
        sprite.position.copy(at)
        sprite.scale.set(p.sizeFrom * p.aspect, p.sizeFrom, 1)
        material.opacity = 1
        this.group.add(sprite)
        this.particles.push({ ...p, sprite, material, age: 0 })
    }

    // Mrak: nafoukne se (v něm se „líhne“ včelka), kolem odletí pár menších obláčků
    // a pak se rozplyne. Trvá ~1,2 s.
    cloud(at: THREE.Vector3) {
        // Velký mrak uprostřed
        this.spawn(this.cloudMaterial, at, {
            velocity: new THREE.Vector3(0, 0.15, 0),
            life: 1.2,
            sizeFrom: 0.15,
            sizeTo: 1.5,
            aspect: CLOUD_ASPECT,
            pop: true,
            fadeFrom: 0.45,
            drag: 0,
            lift: 0,
            wobble: 0,
            phase: 0,
        })
        // Malé obláčky se rozletí do stran
        for (let i = 0; i < 6; i++) {
            const angle = (i / 6) * Math.PI * 2 + Math.random() * 0.5
            this.spawn(this.cloudMaterial, at, {
                velocity: new THREE.Vector3(Math.cos(angle) * 1.6, THREE.MathUtils.randFloat(-0.3, 0.6), Math.sin(angle) * 1.6),
                life: THREE.MathUtils.randFloat(0.8, 1.1),
                sizeFrom: 0.05,
                sizeTo: THREE.MathUtils.randFloat(0.35, 0.55),
                aspect: CLOUD_ASPECT,
                pop: true,
                fadeFrom: 0.4,
                drag: 2.5,
                lift: 0.2,
                wobble: 0,
                phase: 0,
            })
        }
    }

    // Srdíčka: vyletí z místa a stoupají nahoru s kýváním
    hearts(at: THREE.Vector3, count = 6) {
        for (let i = 0; i < count; i++) {
            this.spawn(this.heartMaterial, at, {
                velocity: new THREE.Vector3(
                    THREE.MathUtils.randFloatSpread(0.8),
                    THREE.MathUtils.randFloat(0.4, 0.9),
                    THREE.MathUtils.randFloatSpread(0.8),
                ),
                life: THREE.MathUtils.randFloat(1.2, 1.8),
                sizeFrom: 0.1,
                sizeTo: THREE.MathUtils.randFloat(0.35, 0.55),
                aspect: 1,
                pop: false,
                fadeFrom: 0.5,
                drag: 1,
                lift: 0.4,
                wobble: 0.6,
                phase: Math.random() * 10,
            })
        }
    }

    update(time: number, delta: number) {
        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i]!
            p.age += delta
            const t = p.age / p.life
            if (t >= 1) {
                this.group.remove(p.sprite)
                const base = p.sprite.userData.base as THREE.SpriteMaterial
                if (!this.pool.has(base)) this.pool.set(base, [])
                this.pool.get(base)!.push({ sprite: p.sprite, material: p.material })
                this.particles.splice(i, 1)
                continue
            }
            p.velocity.multiplyScalar(Math.exp(-p.drag * delta))
            p.velocity.y += p.lift * delta
            p.sprite.position.addScaledVector(p.velocity, delta)
            p.sprite.position.x += Math.sin(time * 5 + p.phase) * p.wobble * delta

            // Narůst během první ~třetiny života
            const g = Math.min(t * 3, 1)
            let grow: number
            if (p.pop) {
                const a = g - 1 // back out: přestřelí přes 1 a usadí se → „nafouknutí“
                grow = 1 + 2.70158 * a * a * a + 1.70158 * a * a
            } else {
                grow = 1 - Math.pow(1 - g, 3)
            }
            const size = THREE.MathUtils.lerp(p.sizeFrom, p.sizeTo, grow)
            p.sprite.scale.set(size * p.aspect, size, 1)
            p.material.opacity = 1 - THREE.MathUtils.smoothstep(t, p.fadeFrom, 1)
        }
    }

    dispose() {
        for (const p of this.particles) p.material.dispose()
        for (const list of this.pool.values()) list.forEach((f) => f.material.dispose())
        this.heartMaterial.map?.dispose()
        this.heartMaterial.dispose()
        this.cloudMaterial.map?.dispose()
        this.cloudMaterial.alphaMap?.dispose()
        this.cloudMaterial.dispose()
    }
}

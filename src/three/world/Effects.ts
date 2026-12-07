import * as THREE from 'three'

// Jednoduché částice ze spritů: obláček (spawn včelky) a srdíčka (včelky se mají rády).
// Každá částice má vlastní kopii materiálu → vlastní průhlednost. Textura je sdílená.

type Particle = {
    sprite: THREE.Sprite
    material: THREE.SpriteMaterial
    velocity: THREE.Vector3
    age: number
    life: number
    sizeFrom: number
    sizeTo: number
    drag: number    // jak rychle se zpomaluje (0 = vůbec)
    lift: number    // stoupání (+) / klesání (−) za sekundu²
    wobble: number  // kývání do stran (srdíčka)
    phase: number
}

function canvasTexture(draw: (ctx: CanvasRenderingContext2D, size: number) => void) {
    const size = 64
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    draw(canvas.getContext('2d')!, size)
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    return texture
}

// Měkká bílá „vatička“ (kruh s rozmazaným okrajem)
function createPuffTexture() {
    return canvasTexture((ctx, s) => {
        const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
        // Bílý střed + šedomodrý okraj → je vidět i na světlém nebi
        g.addColorStop(0, 'rgba(255, 255, 255, 1)')
        g.addColorStop(0.45, 'rgba(244, 249, 253, 0.95)')
        g.addColorStop(0.75, 'rgba(196, 214, 230, 0.6)')
        g.addColorStop(1, 'rgba(196, 214, 230, 0)')
        ctx.fillStyle = g
        ctx.fillRect(0, 0, s, s)
    })
}

// Srdíčko ze dvou Bézierových křivek
function createHeartTexture() {
    return canvasTexture((ctx, s) => {
        ctx.fillStyle = '#ff5c8a'
        ctx.beginPath()
        ctx.moveTo(s / 2, s * 0.85)
        ctx.bezierCurveTo(s * 0.05, s * 0.55, s * 0.1, s * 0.12, s / 2, s * 0.3)
        ctx.bezierCurveTo(s * 0.9, s * 0.12, s * 0.95, s * 0.55, s / 2, s * 0.85)
        ctx.fill()
    })
}

export class Effects {
    group = new THREE.Group()
    private particles: Particle[] = []
    private pool = new Map<THREE.Texture, { sprite: THREE.Sprite; material: THREE.SpriteMaterial }[]>()
    private puffTexture = createPuffTexture()
    private heartTexture = createHeartTexture()

    private spawn(texture: THREE.Texture, at: THREE.Vector3, p: Omit<Particle, 'sprite' | 'material' | 'age'>) {
        const free = this.pool.get(texture)?.pop()
        const material = free?.material ?? new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false })
        const sprite = free?.sprite ?? new THREE.Sprite(material)
        sprite.position.copy(at)
        sprite.scale.setScalar(p.sizeFrom)
        material.opacity = 1
        this.group.add(sprite)
        this.particles.push({ ...p, sprite, material, age: 0 })
    }

    // Obláček: kulička vaty, která se rozfoukne do stran a rozplyne
    puff(at: THREE.Vector3) {
        for (let i = 0; i < 22; i++) {
            const dir = new THREE.Vector3().randomDirection()
            dir.y = Math.abs(dir.y) * 0.6 // spíš do stran a nahoru, ne do země
            this.spawn(this.puffTexture, at, {
                velocity: dir.multiplyScalar(THREE.MathUtils.randFloat(0.8, 1.8)),
                life: THREE.MathUtils.randFloat(1.0, 1.6),
                sizeFrom: THREE.MathUtils.randFloat(0.5, 0.8),
                sizeTo: THREE.MathUtils.randFloat(1.1, 1.6),
                drag: 3,
                lift: 0.3,
                wobble: 0,
                phase: 0,
            })
        }
    }

    // Srdíčka: vyletí z místa a stoupají nahoru s kýváním
    hearts(at: THREE.Vector3, count = 6) {
        for (let i = 0; i < count; i++) {
            this.spawn(this.heartTexture, at, {
                velocity: new THREE.Vector3(
                    THREE.MathUtils.randFloatSpread(0.8),
                    THREE.MathUtils.randFloat(0.4, 0.9),
                    THREE.MathUtils.randFloatSpread(0.8),
                ),
                life: THREE.MathUtils.randFloat(1.2, 1.8),
                sizeFrom: 0.1,
                sizeTo: THREE.MathUtils.randFloat(0.35, 0.55),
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
                const texture = p.material.map!
                if (!this.pool.has(texture)) this.pool.set(texture, [])
                this.pool.get(texture)!.push({ sprite: p.sprite, material: p.material })
                this.particles.splice(i, 1)
                continue
            }
            p.velocity.multiplyScalar(Math.exp(-p.drag * delta))
            p.velocity.y += p.lift * delta
            p.sprite.position.addScaledVector(p.velocity, delta)
            p.sprite.position.x += Math.sin(time * 5 + p.phase) * p.wobble * delta

            // Rychle naroste (outCubic), na konci se rozplyne
            const grow = 1 - Math.pow(1 - Math.min(t * 2.5, 1), 3)
            p.sprite.scale.setScalar(THREE.MathUtils.lerp(p.sizeFrom, p.sizeTo, grow))
            p.material.opacity = 1 - THREE.MathUtils.smoothstep(t, 0.5, 1)
        }
    }

    dispose() {
        for (const p of this.particles) p.material.dispose()
        for (const list of this.pool.values()) list.forEach((f) => f.material.dispose())
        this.puffTexture.dispose()
        this.heartTexture.dispose()
    }
}

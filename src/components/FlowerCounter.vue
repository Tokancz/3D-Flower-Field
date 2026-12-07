<script setup lang="ts">
import { computed, ref, watch, useTemplateRef, onBeforeUnmount } from 'vue'
import { animate, type JSAnimation } from 'animejs'
import type { BeeStatus, PlantSource } from '@/three/Experience'
import { plural } from '@/utils/plural'

// Počítadlo kytek: kolik mám, kolik se vejde na kopec, a ukazatel postupu
const props = defineProps<{
  visible: boolean // až po intru
  planted: number
  total: number
  source: PlantSource // kdo zasadil poslední kytku
  bees: BeeStatus
}>()

// Řádek o včelkách: kdy přiletí další / jak blízko je další rande
const beeLine = computed(() => {
  const { bees, nextBeeAt } = props.bees
  if (nextBeeAt !== null) {
    const left = Math.max(0, nextBeeAt - props.planted)
    const which = bees === 0 ? 'první' : 'další'
    return `${which} včelka přiletí za ${format.format(left)} ${plural(left, 'kytku', 'kytky', 'kytek')}`
  }
  return null
})
const showBreed = computed(() => props.bees.nextBeeAt === null && props.bees.bees >= 2)

const format = new Intl.NumberFormat('cs-CZ')

// Čeština: 1 kytka, 2–4 kytky, 5+ kytek
const label = computed(() => {
  const n = props.planted
  if (n === 1) return 'kytka'
  if (n >= 2 && n <= 4) return 'kytky'
  return 'kytek'
})

const progress = computed(() => (props.total > 0 ? props.planted / props.total : 0))
const percent = computed(() => {
  const p = progress.value * 100
  // Na začátku by „0 %“ vypadalo, že se nic neděje → aspoň jedno desetinné místo
  return p < 10 ? p.toFixed(1).replace('.', ',') : Math.floor(p).toString()
})
const full = computed(() => props.total > 0 && props.planted >= props.total)

// Nápověda zmizí po prvním kliknutí v téhle návštěvě
const hasPlanted = ref(false)

// „+1“, které vyletí nad číslo. Každé má vlastní id → Vue je umí přidávat/odebírat
const pops = ref<{ id: number; x: number; bee: boolean }[]>([])
let popId = 0

const count = useTemplateRef<HTMLSpanElement>('count')
let bump: JSAnimation | null = null

watch(
  () => props.planted,
  (now, before) => {
    // Jen přírůstek po intru (ne načtení uložené hry, ne reset)
    if (!props.visible || now !== before + 1) return
    const bee = props.source === 'bee'
    if (!bee) hasPlanted.value = true // nápověda zmizí jen po vlastním kliku

    pops.value.push({ id: popId++, x: Math.random() * 40 - 20, bee })

    // Číslo krátce „poskočí“
    if (count.value) {
      bump?.revert()
      bump = animate(count.value, { scale: [1.18, 1], duration: 450, ease: 'outBack' })
    }
  },
)

function removePop(id: number) {
  pops.value = pops.value.filter((p) => p.id !== id)
}

onBeforeUnmount(() => bump?.revert())
</script>

<template>
  <section class="counter" :class="{ visible, full }" aria-label="Postup zahrady">
    <div class="row">
      <span class="count-wrap">
        <span ref="count" class="count">{{ format.format(planted) }}</span>
        <span
          v-for="p in pops"
          :key="p.id"
          class="pop"
          :class="{ bee: p.bee }"
          :style="{ '--x': `${p.x}px` }"
          aria-hidden="true"
          @animationend="removePop(p.id)"
          >+1</span
        >
      </span>
      <span class="label">{{ label }}</span>
    </div>

    <div
      class="bar"
      role="progressbar"
      :aria-valuenow="planted"
      :aria-valuemin="0"
      :aria-valuemax="total"
      :aria-valuetext="`${format.format(planted)} z ${format.format(total)} kytek`"
    >
      <div class="fill" :style="{ transform: `scaleX(${progress})` }" />
    </div>

    <p class="meta">
      <template v-if="full">Kopec je celý rozkvetlý</template>
      <template v-else>{{ percent }} % z {{ format.format(total) }}</template>
    </p>

    <p class="bees">
      <span class="bee-count" :class="{ none: bees.bees === 0 }"
        >{{ bees.bees }} {{ plural(bees.bees, 'včelka', 'včelky', 'včelek') }}</span
      >
      <span v-if="beeLine" class="bee-line">· {{ beeLine }}</span>
      <span v-else-if="showBreed" class="breed" :title="`Další včelka: ${Math.round(bees.breed * 100)} %`">
        · další včelka
        <span class="breed-bar"><span class="breed-fill" :style="{ transform: `scaleX(${bees.breed})` }" /></span>
      </span>
    </p>

    <p class="hint" :class="{ hidden: hasPlanted || full }">Klikni a zasaď kytku</p>
  </section>
</template>

<style scoped>
.counter {
  position: fixed;
  left: 50%;
  bottom: 2rem;
  min-width: 13rem;
  padding: 0.9rem 1.4rem 0.8rem;
  border-radius: 1.25rem;
  background: rgba(255, 255, 255, 0.6);
  backdrop-filter: blur(6px);
  color: #202020;
  text-align: center;
  user-select: none;
  pointer-events: none; /* klik propadne na canvas → i klik na počítadlo zasadí */

  /* Schované, dokud intro neřekne visible */
  opacity: 0;
  transform: translate(-50%, 0.75rem);
  transition: opacity 0.8s ease, transform 0.8s ease;
}

.counter.visible {
  opacity: 1;
  transform: translate(-50%, 0);
}

.row {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.5rem;
}

.count-wrap {
  position: relative;
}

.count {
  display: inline-block;
  font-family: 'MonumentValley', sans-serif;
  font-size: 2.6rem;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.label {
  font-family: 'MonumentValley', sans-serif;
  font-size: 1.1rem;
  opacity: 0.7;
}

.bar {
  height: 6px;
  margin: 0.6rem 0 0.4rem;
  border-radius: 3px;
  background: rgba(32, 32, 32, 0.1);
  overflow: hidden;
}

.fill {
  height: 100%;
  background: linear-gradient(90deg, #4dacff, #7a6bff);
  transform-origin: left;
  transition: transform 0.4s ease;
}

.meta {
  font-family: system-ui, sans-serif;
  font-size: 0.8rem;
  opacity: 0.6;
}

.bees {
  margin-top: 0.35rem;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  font-family: system-ui, sans-serif;
  font-size: 0.8rem;
  color: #202020;
  white-space: nowrap;
}

.bee-count.none {
  opacity: 0.45;
}

.bee-line {
  opacity: 0.6;
}

.breed {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}

.breed-bar {
  width: 4rem;
  height: 4px;
  border-radius: 2px;
  background: rgba(32, 32, 32, 0.1);
  overflow: hidden;
}

.breed-fill {
  display: block;
  height: 100%;
  background: #ff5c8a;
  transform-origin: left;
  transition: transform 0.4s ease;
}

.full .meta {
  opacity: 0.9;
}

.hint {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 0.75rem);
  transform: translateX(-50%);
  white-space: nowrap;
  font-family: system-ui, sans-serif;
  font-size: 0.85rem;
  color: #202020;
  opacity: 0.7;
  animation: breathe 2.4s ease-in-out infinite;
  transition: opacity 0.6s ease;
}

.hint.hidden {
  opacity: 0;
  animation: none;
}

/* „+1“ vyletí nahoru a zmizí */
.pop {
  position: absolute;
  left: 50%;
  top: 0;
  font-family: 'MonumentValley', sans-serif;
  font-size: 1.1rem;
  color: #4dacff;
  pointer-events: none;
  animation: pop 0.9s ease-out forwards;
}

/* Kytka od včelky: medově žlutá a pomalejší */
.pop.bee {
  color: #e0a800;
  font-size: 0.95rem;
  animation-duration: 1.3s;
}

@keyframes pop {
  from {
    opacity: 1;
    transform: translate(calc(-50% + var(--x)), 0);
  }
  to {
    opacity: 0;
    transform: translate(calc(-50% + var(--x)), -2.2rem);
  }
}

@keyframes breathe {
  0%,
  100% { opacity: 0.45; }
  50% { opacity: 0.85; }
}

@media (prefers-reduced-motion: reduce) {
  .hint { animation: none; }
  .pop { animation-duration: 0.01s; }
}

@media (max-width: 600px) {
  .counter { bottom: 1.25rem; }
}
</style>

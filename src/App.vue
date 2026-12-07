<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import GardenCanvas from './components/GardenCanvas.vue'
import GardenTitle from './components/GardenTitle.vue'
import SoundToggle from './components/SoundToggle.vue'
import FlowerCounter from './components/FlowerCounter.vue'
import GameToast from './components/GameToast.vue'
import type { BeeStatus, GameEvent, PlantSource } from './three/Experience'
import { numberFormat, plural } from './utils/plural'

// App je "prostředník": canvas mu řekne (emit), že je čas, a on to předá nadpisu (prop)
const showTitle = ref(false)

// Hra: kolik kytek je zasazeno (posílá 3D svět) a jestli už skončilo intro
const ready = ref(false)
const planted = ref(1)
const total = ref(0)
const lastSource = ref<PlantSource>('other') // kdo zasadil poslední kytku (klik / včelka)
function onPlanted(p: number, t: number, source: PlantSource) {
  lastSource.value = source
  planted.value = p
  total.value = t
}

const beeStatus = ref<BeeStatus>({ bees: 0, nextBeeAt: null, breed: 0 })

// Události ze hry → text hlášky
const toast = useTemplateRef('toast')
function onEvent(e: GameEvent) {
  let text = ''
  if (e.type === 'away') {
    const parts = [
      `Mezitím ${plural(e.flowers, 'vyrostla', 'vyrostly', 'vyrostlo')} ${numberFormat.format(e.flowers)} ${plural(e.flowers, 'kytka', 'kytky', 'kytek')} 🌼`,
    ]
    if (e.bees > 0) {
      parts.push(`${plural(e.bees, 'přibyla', 'přibyly', 'přibylo')} ${e.bees} ${plural(e.bees, 'včelka', 'včelky', 'včelek')}`)
    }
    text = parts.join(' a ')
  } else if (e.type === 'firstBee') text = 'Přiletěla první včelka! 🐝 Sama ti bude sázet kytky.'
  else if (e.type === 'secondBee') text = 'Přiletěla druhá včelka! Teď se můžou množit 💕'
  else text = `Narodila se nová včelka! 🐝 Už jich je ${e.bees}.`
  toast.value?.show(text)
}
</script>

<template>
  <main>
    <GardenCanvas
      @title="showTitle = true"
      @ready="ready = true"
      @planted="onPlanted"
      @bees="beeStatus = $event"
      @event="onEvent"
    />
    <GardenTitle :visible="showTitle" />

    <!-- Canvas je pro Google i čtečky obrazovky "prázdný obrázek".
         Tenhle text není vidět, ale roboti a nevidomí uživatelé ho přečtou. -->
    <p class="visually-hidden">
      Klidná 3D hra na zahrádku: na vršku kopečku roste jedna modrá kytka.
      Kliknutím (nebo mezerníkem) zasadíš další – zahrada se rozrůstá od středu ven,
      dokud nerozkvete celý kopec. Po prvních sto kytkách přiletí včelka, později druhá,
      a pak se včelky množí. Po opylení občas odnesou pyl na volné místo a zasadí kytku samy,
      i když je hra zavřená. Postup se ukládá.
      Pohybem myši kytky rozvlníš, včelky se při tom polekají a odletí.
      Kamera: tažení myší otáčí, prostřední tlačítko posouvá, kolečko přibližuje,
      klávesy W A S D pohyb. Klávesa M zapne nebo vypne hudbu.
    </p>

    <FlowerCounter
      :visible="ready"
      :planted="planted"
      :total="total"
      :source="lastSource"
      :bees="beeStatus"
    />
    <GameToast ref="toast" />
    <SoundToggle :visible="showTitle" />
  </main>
</template>

<style>
/* Skryté pro oči, ale ne pro čtečky obrazovky a vyhledávače.
   (display: none by to schovalo i jim – proto tenhle "trik") */
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

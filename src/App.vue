<script setup lang="ts">
import { ref } from 'vue'
import GardenCanvas from './components/GardenCanvas.vue'
import GardenTitle from './components/GardenTitle.vue'
import SoundToggle from './components/SoundToggle.vue'
import FlowerCounter from './components/FlowerCounter.vue'
import type { PlantSource } from './three/Experience'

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
</script>

<template>
  <main>
    <GardenCanvas @title="showTitle = true" @ready="ready = true" @planted="onPlanted" />
    <GardenTitle :visible="showTitle" />

    <!-- Canvas je pro Google i čtečky obrazovky "prázdný obrázek".
         Tenhle text není vidět, ale roboti a nevidomí uživatelé ho přečtou. -->
    <p class="visually-hidden">
      Klidná 3D hra na zahrádku: na vršku kopečku roste jedna modrá kytka.
      Kliknutím (nebo mezerníkem) zasadíš další – zahrada se rozrůstá od středu ven,
      dokud nerozkvete celý kopec. Včelky po opylení občas odnesou pyl na volné místo
      a zasadí kytku samy. Postup se ukládá.
      Pohybem myši kytky rozvlníš, včelky se při tom polekají a odletí.
      Kamera: tažení myší otáčí, prostřední tlačítko posouvá, kolečko přibližuje,
      klávesy W A S D pohyb. Klávesa M zapne nebo vypne hudbu.
    </p>

    <FlowerCounter :visible="ready" :planted="planted" :total="total" :source="lastSource" />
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

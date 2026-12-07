<script setup lang="ts">
import { onMounted, onBeforeUnmount, useTemplateRef } from 'vue'
import { Experience, type PlantSource } from '@/three/Experience'

// Události, které komponenta posílá rodiči ("data dolů přes props, zprávy nahoru přes emit")
const emit = defineEmits<{
  title: []
  ready: []
  planted: [planted: number, total: number, source: PlantSource]
}>()

const container = useTemplateRef<HTMLDivElement>('container')
let experience: Experience | null = null
onMounted(() => {
  experience = new Experience(container.value!, {
    onTitle: () => emit('title'), // 3D svět → Vue
    onReady: () => emit('ready'),
    onPlantedChange: (planted, total, source) => emit('planted', planted, total, source),
  })
})

onBeforeUnmount(() => {
  experience?.dispose()
  experience = null
})
</script>

<template>
  <div ref="container" class="garden" />
</template>

<style scoped>
.garden {
  position: fixed;
  inset: 0;
}
</style>

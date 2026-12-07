<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'

// Krátké hlášky pod nadpisem („Přiletěla první včelka!“). Rodič volá show(text).
const messages = ref<{ id: number; text: string }[]>([])
let nextId = 0
const timers = new Set<ReturnType<typeof setTimeout>>()

function show(text: string, duration = 4500) {
  const id = nextId++
  messages.value.push({ id, text })
  const timer = setTimeout(() => {
    messages.value = messages.value.filter((m) => m.id !== id)
    timers.delete(timer)
  }, duration)
  timers.add(timer)
}

// Rodič si show() zavolá přes ref na komponentu
defineExpose({ show })

onBeforeUnmount(() => timers.forEach(clearTimeout))
</script>

<template>
  <!-- aria-live: čtečka obrazovky hlášky přečte (jsou řídké, nevyrušují) -->
  <div class="toasts" aria-live="polite">
    <TransitionGroup name="toast">
      <p v-for="m in messages" :key="m.id" class="toast">{{ m.text }}</p>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  bottom: 13rem; /* nad počítadlem a nápovědou → vršek kopce zůstane volný */
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column-reverse; /* nejnovější dole u počítadla */
  align-items: center;
  gap: 0.5rem;
  pointer-events: none;
  user-select: none;
}

.toast {
  padding: 0.55rem 1.1rem;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.75);
  backdrop-filter: blur(6px);
  font-family: system-ui, sans-serif;
  font-size: 0.95rem;
  color: #202020;
  white-space: nowrap;
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.5s ease, transform 0.5s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(0.5rem);
}

@media (max-width: 600px) {
  .toasts { bottom: 12rem; }
  .toast { white-space: normal; text-align: center; max-width: 90vw; }
}
</style>

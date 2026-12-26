<template>
  <div class="app-shell-background">
    <router-view :key="$route.name === 'AnimationPlayer' ? $route.fullPath : $route.name" />
  </div>
</template>

<script setup>
</script>

<style scoped>
.app-shell-background {
  min-height: 100vh;
}
</style>

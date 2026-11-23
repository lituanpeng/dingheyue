<script setup>
const { isBatch } = useBusinessMode()
</script>
<template><BatchGuide v-if="isBatch" /><SingleGuide v-else /></template>

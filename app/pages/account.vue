<script setup>
const { isBatch } = useBusinessMode()
</script>
<template><BatchAccount v-if="isBatch" /><SingleAccount v-else /></template>

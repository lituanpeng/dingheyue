<script setup>
const { isBatch } = useBusinessMode()
</script>
<template><BatchHome v-if="isBatch" /><SingleHome v-else /></template>

<script setup>
const { isBatch } = useBusinessMode()
</script>
<template><BatchOrderCreate v-if="isBatch" /><SingleOrderCreate v-else /></template>

<script setup>
import { ref } from 'vue'
import { VAlert } from 'vuetify/components/VAlert'
import { VBtn } from 'vuetify/components/VBtn'
import { VCard } from 'vuetify/components/VCard'
import { VTextField } from 'vuetify/components/VTextField'
import { adminPasswordMaxLength, adminUserMaxLength } from '../../shared/admin-contract.js'
import { adminRequest } from './api.js'

const emit = defineEmits(['signed-in'])
const username = ref('')
const password = ref('')
const busy = ref(false)
const problem = ref('')

async function signIn() {
  if (busy.value) return
  busy.value = true
  problem.value = ''
  try {
    const session = await adminRequest('/session', {
      method: 'POST',
      body: { username: username.value.trim(), password: password.value },
    })
    emit('signed-in', session.user)
  } catch (error) {
    problem.value = error.message
  } finally {
    password.value = ''
    busy.value = false
  }
}
</script>

<template>
  <VCard class="login-card" variant="outlined" rounded="xl">
    <h1 id="login-title">Вход в панель управления</h1>
    <VAlert v-if="problem" type="error" variant="tonal" class="mt-4" role="alert">{{ problem }}</VAlert>
    <form class="login-form" aria-labelledby="login-title" @submit.prevent="signIn">
      <VTextField v-model="username" name="username" label="Логин" autocomplete="username" required :maxlength="adminUserMaxLength" />
      <VTextField v-model="password" name="password" label="Пароль" type="password" autocomplete="current-password" required :maxlength="adminPasswordMaxLength" />
      <VBtn type="submit" color="primary" variant="flat" size="large" :loading="busy">Войти</VBtn>
    </form>
  </VCard>
</template>

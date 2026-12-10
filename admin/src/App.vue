<script setup>
import { KeepAlive, onMounted, ref } from 'vue'
import { VAlert } from 'vuetify/components/VAlert'
import { VApp } from 'vuetify/components/VApp'
import { VBtn } from 'vuetify/components/VBtn'
import { VMain } from 'vuetify/components/VMain'
import { VProgressLinear } from 'vuetify/components/VProgressLinear'
import { VTab, VTabs } from 'vuetify/components/VTabs'
import { brand } from '../../shared/brand.js'
import { catalog } from '../../shared/catalog.js'
import { company } from '../../shared/company.js'
import CatalogEditor from './CatalogEditor.vue'
import CompanyEditor from './CompanyEditor.vue'
import LoginForm from './LoginForm.vue'
import { adminRequest } from './api.js'

const user = ref('')
const collection = ref('locations')
const loading = ref(true)
const problem = ref('')
const signingOut = ref(false)
const sections = { ...catalog, company }

function signedOut() {
  user.value = ''
  collection.value = 'locations'
}

async function restoreSession() {
  loading.value = true
  problem.value = ''
  try {
    user.value = (await adminRequest('/session')).user
  } catch (error) {
    if (error.status !== 401) problem.value = error.message
  } finally {
    loading.value = false
  }
}

async function signOut() {
  signingOut.value = true
  problem.value = ''
  try {
    await adminRequest('/session', { method: 'DELETE' })
    signedOut()
  } catch (error) {
    if (error.status === 401) signedOut()
    else problem.value = error.message
  } finally {
    signingOut.value = false
  }
}

onMounted(restoreSession)
</script>

<template>
  <VApp>
    <header class="admin-top">
      <div class="admin-rail top-inner">
        <a class="admin-brand" href="/" aria-label="На сайт Твоя Мойка">
          <img :src="brand.logoUrl" width="36" height="36" alt="">
          <strong>{{ brand.name }}</strong>
        </a>
        <span class="admin-label">Панель управления</span>
        <VBtn v-if="user" class="sign-out" variant="outlined" size="small" :loading="signingOut" @click="signOut">Выйти</VBtn>
      </div>
    </header>

    <VMain>
      <VProgressLinear v-if="loading" indeterminate color="primary" aria-label="Проверка сеанса" />
      <div class="admin-rail admin-content">
        <VAlert v-if="problem" type="error" variant="tonal" class="mb-4" role="alert">
          {{ problem }}
          <VBtn v-if="!user" variant="text" size="small" @click="restoreSession">Повторить</VBtn>
        </VAlert>
        <template v-if="user">
          <VTabs v-model="collection" color="primary" aria-label="Разделы панели">
            <VTab
              v-for="(section, key) in sections"
              :id="'tab-' + key"
              :key="key"
              :value="key"
              :aria-controls="'panel-' + key"
            >{{ section.tab }}</VTab>
          </VTabs>
          <KeepAlive>
            <CompanyEditor v-if="collection === 'company'" @signed-out="signedOut" />
          </KeepAlive>
          <CatalogEditor v-if="collection !== 'company'" :key="collection" :collection="collection" @signed-out="signedOut" />
        </template>
        <LoginForm v-else-if="!loading && !problem" @signed-in="user = $event" />
      </div>
    </VMain>
  </VApp>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { VAlert } from 'vuetify/components/VAlert'
import { VBtn } from 'vuetify/components/VBtn'
import { VProgressLinear } from 'vuetify/components/VProgressLinear'
import { VTextField } from 'vuetify/components/VTextField'
import { VTextarea } from 'vuetify/components/VTextarea'
import { company, needsCompanyName } from '../../shared/company.js'
import { adminRequest } from './api.js'

const emit = defineEmits(['signed-out'])
const draft = ref(null)
const loading = ref(true)
const saving = ref(false)
const stale = ref(false)
const error = ref('')
const notice = ref('')

async function load() {
  loading.value = true
  error.value = ''
  try {
    draft.value = await adminRequest(company.endpoint)
    stale.value = false
  } catch (failure) {
    if (failure.status === 401) emit('signed-out')
    else error.value = failure.message
  } finally {
    loading.value = false
  }
}

async function save() {
  if (loading.value || saving.value || stale.value) return
  notice.value = ''
  if (needsCompanyName(draft.value)) {
    error.value = 'Укажите название компании или очистите все поля.'
    return
  }

  error.value = ''
  saving.value = true
  try {
    const saved = await adminRequest(company.endpoint, { method: 'PUT', body: draft.value })
    draft.value = saved
    notice.value = saved.name ? 'Реквизиты сохранены.' : 'Реквизиты убраны с сайта.'
  } catch (failure) {
    if (failure.status === 401) emit('signed-out')
    else {
      stale.value = failure.status === 409
      error.value = failure.message
    }
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section id="panel-company" class="catalog" role="tabpanel" aria-labelledby="tab-company">
    <div class="catalog-heading">
      <h1>{{ company.title }}</h1>
    </div>

    <VProgressLinear v-if="loading" indeterminate color="primary" aria-label="Загрузка реквизитов" />
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" role="alert">
      {{ error }}
      <VBtn v-if="stale || !draft" size="small" variant="text" @click="load">
        {{ stale ? 'Загрузить сохранённые реквизиты' : 'Повторить' }}
      </VBtn>
    </VAlert>
    <VAlert v-if="notice" type="success" variant="tonal" class="mb-4" role="status">{{ notice }}</VAlert>

    <form v-if="draft" class="company-form" @submit.prevent="save">
      <p class="mb-4">Сохранённые реквизиты видны в подвале сайта. Чтобы убрать блок, очистите все поля и сохраните изменения.</p>
      <component
        v-for="{ key, label, max, inputMode, multiline } in company.fields"
        :is="multiline ? VTextarea : VTextField"
        :key="key"
        v-model="draft[key]"
        v-bind="multiline ? { rows: 2, autoGrow: true, maxRows: 6 } : {}"
        :label="label"
        :inputmode="inputMode"
        :maxlength="max"
        :disabled="loading || saving"
      />
      <VBtn type="submit" color="primary" variant="flat" :disabled="loading || stale" :loading="saving">Сохранить</VBtn>
    </form>
  </section>
</template>

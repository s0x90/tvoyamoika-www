<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { VAlert } from 'vuetify/components/VAlert'
import { VBtn } from 'vuetify/components/VBtn'
import { VProgressLinear } from 'vuetify/components/VProgressLinear'
import { VTextField } from 'vuetify/components/VTextField'
import { VTextarea } from 'vuetify/components/VTextarea'
import { company, needsCompanyName, readCompanyField } from '../../shared/company.js'
import { adminRequest } from './api.js'

const emit = defineEmits(['signed-out'])
const draft = ref(null)
const loading = ref(true)
const saving = ref(false)
const stale = ref(false)
const error = ref('')
const notice = ref('')
const panel = ref(null)
const recoveryButton = ref(null)
const fieldErrors = computed(() => draft.value ? Object.fromEntries(company.fields.map((field) => [
  field.key, readCompanyField(field, draft.value[field.key]).error,
])) : {})
const invalidFields = computed(() => Object.values(fieldErrors.value).some(Boolean))

async function focusAfterRecovery() {
  await nextTick()
  const active = document.activeElement
  if (!panel.value?.isConnected || (active !== document.body && !panel.value.contains(active))) return
  const target = error.value ? recoveryButton.value?.$el : panel.value.querySelector('input')
  target?.focus()
}

async function load(restoreFocus = false) {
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
    if (restoreFocus) await focusAfterRecovery()
  }
}

async function save() {
  if (loading.value || saving.value || stale.value || invalidFields.value) return
  notice.value = ''
  if (needsCompanyName(draft.value)) {
    error.value = 'Укажите название компании или очистите все поля.'
    return
  }

  error.value = ''
  const focusInForm = panel.value.contains(document.activeElement)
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
      if (stale.value && focusInForm) await focusAfterRecovery()
    }
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section id="panel-company" ref="panel" class="catalog" role="tabpanel" aria-labelledby="tab-company">
    <div class="catalog-heading">
      <h1>{{ company.title }}</h1>
    </div>

    <VProgressLinear v-if="loading" indeterminate color="primary" aria-label="Загрузка реквизитов" />
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" role="alert">
      {{ error }}
      <p v-if="stale" id="company-reload-description" class="mt-2">Сброс заменит ваши правки сохранёнными реквизитами.</p>
      <VBtn
        v-if="stale || !draft"
        ref="recoveryButton"
        class="company-reload mt-2"
        size="small"
        variant="text"
        :aria-describedby="stale ? 'company-reload-description' : undefined"
        @click="load(true)"
      >
        {{ stale ? 'Сбросить правки' : 'Повторить' }}
      </VBtn>
    </VAlert>
    <VAlert v-if="notice" type="success" variant="tonal" class="mb-4" role="status">{{ notice }}</VAlert>

    <form v-if="draft" class="company-form" @submit.prevent="save">
      <p class="mb-4">Сохранённые реквизиты видны в подвале сайта. Чтобы убрать блок, очистите все поля и сохраните изменения.</p>
      <component
        v-for="{ key, label, inputMode, multiline } in company.fields"
        :is="multiline ? VTextarea : VTextField"
        :key="key"
        v-model="draft[key]"
        v-bind="multiline ? { rows: 2, autoGrow: true, maxRows: 6 } : {}"
        :label="label"
        :inputmode="inputMode"
        :error-messages="fieldErrors[key]"
        :aria-invalid="fieldErrors[key] ? 'true' : undefined"
        :disabled="loading || saving"
      />
      <VBtn type="submit" color="primary" variant="flat" :disabled="loading || stale || invalidFields" :loading="saving">Сохранить</VBtn>
    </form>
  </section>
</template>

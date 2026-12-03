<script setup>
import { onMounted, ref, watch } from 'vue'
import { mdiPencilOutline, mdiPlus } from '@mdi/js'
import { VAlert } from 'vuetify/components/VAlert'
import { VBtn } from 'vuetify/components/VBtn'
import { VCard, VCardActions, VCardText, VCardTitle } from 'vuetify/components/VCard'
import { VCheckbox } from 'vuetify/components/VCheckbox'
import { VChip } from 'vuetify/components/VChip'
import { VDialog } from 'vuetify/components/VDialog'
import { VProgressLinear } from 'vuetify/components/VProgressLinear'
import { VSelect } from 'vuetify/components/VSelect'
import { VTable } from 'vuetify/components/VTable'
import { VTextField } from 'vuetify/components/VTextField'
import { VTextarea } from 'vuetify/components/VTextarea'
import { catalog, invalidCoordinatesMessage, maxCatalogPosition, parseCoordinates } from '../../shared/catalog.js'
import { adminRequest } from './api.js'
import { readPendingCreation, writePendingCreation } from './pending-creation.js'

const props = defineProps({ collection: { type: String, required: true } })
const emit = defineEmits(['signed-out'])
const config = catalog[props.collection]
const endpoint = '/content/' + props.collection
const rejectedCreateStatuses = new Set([400, 401, 403, 413, 415])
const rows = ref([])
const loading = ref(true)
const error = ref('')
const formError = ref('')
const notice = ref('')
const dialog = ref(false)
const saving = ref(false)
const draft = ref({})
const formTitle = ref(null)
const pendingCreation = ref(readPendingCreation(props.collection))
let editorTrigger = null
let createKey = null

function setPendingCreation(pending) {
  pendingCreation.value = pending
  writePendingCreation(props.collection, pending)
}

async function loadRows() {
  loading.value = true
  error.value = ''
  try {
    rows.value = await adminRequest(endpoint)
    if (pendingCreation.value && rows.value.some((row) => row.createKey === pendingCreation.value.key)) {
      setPendingCreation(null)
      if (!dialog.value) notice.value = 'Добавленная запись найдена в списке.'
    }
  } catch (failure) {
    if (failure.status === 401) emit('signed-out')
    else error.value = failure.message
  } finally {
    loading.value = false
  }
}

function openEditor(event, row) {
  const nextPosition = Math.min(maxCatalogPosition, (rows.value.at(-1)?.position ?? 0) + 10)
  const initial = Object.fromEntries(config.fields.map(({ key, options }) => [key, options?.[0].value ?? '']))
  const pending = row ? null : pendingCreation.value
  draft.value = { ...initial, position: nextPosition, published: false, ...(row ?? pending?.body) }
  formError.value = ''
  notice.value = ''
  editorTrigger = event.currentTarget
  createKey = row ? null : pending?.key ?? crypto.randomUUID()
  dialog.value = true
}

async function save() {
  if (saving.value) return
  const { id, position, ...fields } = draft.value
  if (position === '' || position === null || config.fields.some(({ key, required }) => required && !fields[key].trim())) {
    formError.value = 'Заполните обязательные поля.'
    return
  }
  if (fields.coordinates?.trim() && !parseCoordinates(fields.coordinates)) {
    formError.value = invalidCoordinatesMessage
    return
  }

  formError.value = ''
  saving.value = true
  const body = { ...fields, position: Number(position) }
  const retryingCreate = !id && pendingCreation.value?.key === createKey
  if (!id) setPendingCreation({ key: createKey, body })
  try {
    const saved = await adminRequest(id ? endpoint + '/' + id : endpoint, {
      method: id ? 'PUT' : 'POST',
      body,
      createKey,
    })
    rows.value = [...rows.value.filter((row) => row.id !== saved.id), saved]
      .sort((left, right) => left.position - right.position || left.id - right.id)
    if (!id) setPendingCreation(null)
    dialog.value = false
    notice.value = saved.published ? 'Запись опубликована.' : 'Черновик сохранён.'
  } catch (failure) {
    if (!id && !retryingCreate && rejectedCreateStatuses.has(failure.status)) setPendingCreation(null)
    if (failure.status === 401) {
      emit('signed-out')
    } else {
      formError.value = failure.message
      if (failure.status === 409) await loadRows()
    }
  } finally {
    saving.value = false
  }
}

onMounted(loadRows)
watch(dialog, (open) => {
  if (!open && pendingCreation.value) void loadRows()
})
</script>

<template>
  <section :id="'panel-' + collection" class="catalog" role="tabpanel" :aria-labelledby="'tab-' + collection">
    <div class="catalog-heading">
      <h1 id="catalog-title">{{ config.title }}</h1>
      <VBtn color="primary" variant="flat" :prepend-icon="mdiPlus" :disabled="loading || Boolean(error)" @click="openEditor($event)">
        {{ pendingCreation ? 'Продолжить добавление' : config.add }}
      </VBtn>
    </div>

    <VProgressLinear v-if="loading" indeterminate color="primary" aria-label="Загрузка записей" />
    <VAlert v-if="error" type="error" variant="tonal" class="mb-4" role="alert">
      {{ error }}
      <VBtn class="ml-2" size="small" variant="text" @click="loadRows">Повторить</VBtn>
    </VAlert>
    <VAlert v-if="notice" type="success" variant="tonal" class="mb-4" role="status">{{ notice }}</VAlert>

    <VTable v-if="!loading && !error" class="catalog-table" density="comfortable">
      <caption class="sr-only">{{ config.title }}</caption>
      <thead>
        <tr>
          <th scope="col">Название</th>
          <th scope="col">Статус</th>
          <th scope="col">Порядок</th>
          <th scope="col"><span class="sr-only">Действия</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id">
          <th scope="row">
            <strong>{{ row.title }}</strong>
            <small v-if="row.city">{{ row.city }}, {{ row.address }}</small>
            <small v-else-if="row.tariff">{{ row.tariff }}</small>
          </th>
          <td><VChip size="small" :color="row.published ? 'primary' : undefined" variant="tonal">{{ row.published ? 'Опубликовано' : 'Черновик' }}</VChip></td>
          <td>{{ row.position }}</td>
          <td class="edit-cell">
            <VBtn :icon="mdiPencilOutline" variant="text" :aria-label="'Редактировать: ' + row.title" @click="openEditor($event, row)" />
          </td>
        </tr>
        <tr v-if="!rows.length"><td class="empty-row" colspan="4">{{ config.empty }}</td></tr>
      </tbody>
    </VTable>

    <VDialog
      v-model="dialog"
      :persistent="saving"
      max-width="38rem"
      aria-labelledby="editor-title"
      @after-enter="formTitle?.focus()"
      @after-leave="editorTrigger?.focus()"
    >
      <VCard rounded="xl">
        <form @submit.prevent="save">
          <VCardTitle>
            <h2 id="editor-title" ref="formTitle" tabindex="-1">{{ draft.id ? 'Редактировать запись' : config.add }}</h2>
          </VCardTitle>
          <VCardText>
            <VAlert v-if="formError" type="error" variant="tonal" class="mb-4" role="alert">{{ formError }}</VAlert>
            <template v-for="field in config.fields" :key="field.key">
              <VSelect v-if="field.options" v-model="draft[field.key]" :label="field.label" :items="field.options" :disabled="saving" />
              <component
                :is="field.multiline ? VTextarea : VTextField"
                v-else
                v-model="draft[field.key]"
                :label="field.label"
                :hint="field.hint"
                :persistent-hint="Boolean(field.hint)"
                :maxlength="field.max"
                :required="field.required"
                :disabled="saving"
              />
            </template>
            <VTextField v-model="draft.position" type="number" label="Порядок" min="0" :max="maxCatalogPosition" step="1" hint="Записи с меньшим числом идут первыми." persistent-hint required :disabled="saving" />
            <VCheckbox v-model="draft.published" label="Показывать на сайте" color="primary" hide-details :disabled="saving" />
          </VCardText>
          <VCardActions>
            <VBtn variant="text" :disabled="saving" @click="dialog = false">Отмена</VBtn>
            <VBtn type="submit" color="primary" variant="flat" :loading="saving">Сохранить</VBtn>
          </VCardActions>
        </form>
      </VCard>
    </VDialog>
  </section>
</template>

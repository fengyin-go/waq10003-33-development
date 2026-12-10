<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">测绘数据台</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">工程测绘队管理控制网与观测数据，沿导线核对待检与复测结果。</span>
        <label class="actor-picker">
          <span>当前操作人</span>
          <input
            v-model="actor"
            data-testid="actor-input"
            list="actor-options"
            placeholder="未选择"
            @input="onActorInput"
          />
          <datalist id="actor-options">
            <option v-for="name in actorOptions" :key="name" :value="name" />
          </datalist>
        </label>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

import { currentActor, setActor } from '@/data/actor'

const navItems = [{ label: "运营概览", path: "/" }, { label: "控制点", path: "/cpoint" }, { label: "水准路线", path: "/leveling" }, { label: "导线测站", path: "/traverse_st" }, { label: "GNSS基线", path: "/gnss" }, { label: "全站仪读数", path: "/tsreading" }, { label: "水准标石", path: "/benchmark" }, { label: "测量标志", path: "/monument" }, { label: "平差计算", path: "/adjustment" }, { label: "坐标转换", path: "/transform" }, { label: "误差预算", path: "/errorbudget" }, { label: "仪器校准", path: "/calibration" }, { label: "外协领用", path: "/calaloan" }, { label: "观测组", path: "/observset" }, { label: "网平差", path: "/networkadj" }, { label: "基准定义", path: "/datum" }, { label: "投影参数", path: "/projection" }, { label: "外业草图", path: "/sketchbook" }, { label: "质量检查", path: "/qacheck" }, { label: "数据交付", path: "/datapack" }]

// 外协领用按具名身份办理：这里选的人就是签发与确认时核对的当前操作人。
const actorOptions = ['方宁', '程禾', '岑砺', '秦蔚']
const actor = ref('')

function onActorInput() {
  setActor(actor.value)
}

onMounted(() => {
  const fromUrl = new URLSearchParams(window.location.search).get('actor')
  if (fromUrl) {
    setActor(fromUrl)
  }
  actor.value = currentActor()
})
</script>

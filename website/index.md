---
layout: home

hero:
  name: "Playwright User Sys"
  text: "分布式 Playwright 浏览器管理系统"
  tagline: 多用户 · 积分计费 · CDP 直连 · 集群部署
  image:
    src: /logo.png
    alt: Playwright User Sys
  actions:
    - theme: brand
      text: 快速开始
      link: /guide/getting-started
    - theme: alt
      text: API 文档
      link: /api/rest-api
    - theme: alt
      text: GitHub
      link: https://github.com/dyyz1993/playwright-user-sys

features:
  - icon: 🌐
    title: 多用户管理
    details: JWT 认证 + 角色权限 + API Key 访问，支持管理员和普通用户分级管理
  - icon: 💰
    title: 积分计费
    details: 按使用量计费，支持充值、用量追踪和自动扣费，灵活控制成本
  - icon: 🔗
    title: CDP 直连
    details: WebSocket 代理实现 CDP 直连，Playwright 原生连接浏览器实例
  - icon: 🖥️
    title: 分布式集群
    details: 多机器节点部署，gRPC 通信，自动负载均衡和故障转移
  - icon: 📁
    title: 文件管理
    details: 标准上传 + 分布式文件传输，支持大文件分片上传
  - icon: 🎮
    title: API Playground
    details: 内置 Web UI（/admin/），在线测试接口，实时查看请求响应
---

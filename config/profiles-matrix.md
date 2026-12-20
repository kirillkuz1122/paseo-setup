# Матрица профилей и роутинга моделей в Paseo

В `config/config.example.json` настроены 5 терминальных профилей (`claude`, `codex`, `opencode`, `pi`, `antigravity`) и 13 профилей агентов.

| Категория задач | Рекомендуемый профиль | Провайдер / модель | Thinking / Mode |
| --- | --- | --- | --- |
| Мелкие задачи, скрипты, тесты, доки, аудит, параллельная рутина | `DeepSeek V4.1 Flash` | `dsh-pi` / `ds-free/deepseek-v4.1-flash` | `max` / `standard` |
| Быстрый ресёрч и итерации | `Gemini 4 Hydrogen` | `antigravity` / `gemini-4-hydrogen` | `high` / `full-access` |
| Обычный код, рефакторинг, браузер | `GPT-6.2-Sol` / `GPT-6.1 Terra` | `codex` / `gpt-6.2-sol`, `gpt-6.1-terra` | `medium` / `auto-review` |
| Визуал, сложные анимации, моушн | `GPT-6.3-Astra` | `codex` / `gpt-6.3-astra` | `medium` / `auto-review` |
| Сложная архитектура, критичные баги, финальная приёмка | `Opus 5.5` / `Sonnet 5.5` | `claude` (или `antigravity`) | `medium` / `auto` |

> Примечание: профиль `DeepSeek V4 Pro` оставлен в `config.example.json` для совместимости, но в повседневной работе предпочтительнее `DeepSeek V4.1 Flash` с `thinkingOptionId: "max"`.

## Почему отключены часть плагинов
На VPS с ограниченной ОЗУ отключены `better-paseo`, `skills`, `switch-provider`, `git-tree`, `work-timer`, `paseo-files` — их можно включить командой `paseo plugin enable <id>`, когда они реально нужны.

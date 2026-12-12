# ATRIO CRM · Carmen

App web (móvil y portátil) para el CRM de Carmen, ATRIO Inmobiliaria.

- Datos: Supabase, proyecto "ATRIO CRM" (eu-west-3). Login con correo y contraseña; la primera cuenta creada es la dueña y la única con acceso (RLS).
- IA: función `extraer` en Supabase (`servidor/funcion-extraer.ts`). Usa la clave que se pega en Ajustes (Gemini gratis, o Claude si empieza por `sk-ant-`). La clave nunca vuelve al navegador.
- Funciona sin cobertura: guarda los cambios y los sube al volver la conexión.
- Instalar en el móvil: abrir el enlace en Chrome → menú ⋮ → «Añadir a pantalla de inicio».

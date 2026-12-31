# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

## Phân tích văn bản chỉ đạo

Mọi kết quả phân tích, dù của Gemini hay Claude, đều vào mục "Cần Văn phòng xác nhận"; chỉ khi bấm Xác nhận mới tạo hoặc cập nhật nhiệm vụ.

Claude phân tích ngoài ứng dụng ghi kết quả vào bảng `directive_documents` theo quy ước: `ai_status = 'pending'`, `ai_model` bắt đầu bằng `claude`, `ai_result` là JSON cùng cấu trúc với phần định dạng đầu ra trong `server/directives/documentAnalyzer.js`. Khi bấm Đồng bộ, `importStagedClaudeResults` chuyển kết quả thành đề xuất chờ duyệt và không gọi Gemini cho văn bản đó.

Kiểm thử: `npm test`.

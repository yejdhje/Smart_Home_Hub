// Firebase 配置檔案範本
// Firebase Configuration Template
// 
// 使用說明：
// 1. 複製此檔案並重新命名為 firebase-config.js
// 2. 將下方的佔位符號替換為您的實際 Firebase 專案資訊
// 3. firebase-config.js 已加入 .gitignore，不會被推送到 Git
//
// Instructions:
// 1. Copy this file and rename it to firebase-config.js
// 2. Replace the placeholders below with your actual Firebase project information
// 3. firebase-config.js is included in .gitignore and won't be pushed to Git

const firebaseConfig = {
  apiKey: "AIzaSyBFAtnYraf_4jT5krmPA-eZRA4XP_T6vCI",
  authDomain: "smart-space-e9090.firebaseapp.com",
  databaseURL: "https://smart-space-e9090-default-rtdb.firebaseio.com",
  projectId: "smart-space-e9090",
  storageBucket: "smart-space-e9090.firebasestorage.app",
  messagingSenderId: "754833168599",
  appId: "1:754833168599:web:fbe76ebb44d98f35ce3892",
  measurementId: "G-3E2TSEV70K"
};

// 匯出配置供其他檔案使用
// Export configuration for use in other files
if (typeof module !== 'undefined' && module.exports) {
    module.exports = firebaseConfig;
}

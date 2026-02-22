# Fuel Gas System Interactive Quiz

This project runs a Kahoot style quiz for up to 30 participants.

Content source
The 20 questions come from the Fuel Gas System training slides.

## Features
- Host creates a live session
- Host shows a QR code
- Participants join with their phone and enter their name
- Host starts the quiz and moves to the next question
- One point for each correct answer
- Results page shows a ranked table
- Results export as CSV

## Run locally
1. Install Node.js 18+
2. Install deps
   npm install
3. Start
   npm start
4. Open
   http://localhost:3000

## Use the app
1. Open /host
2. Create a session
3. Show the QR code
4. Participants scan and join
5. Click Start quiz
6. Click Next question until the end
7. Open Results and download CSV

## Deploy on Render
Option A, Render Blueprint
1. Push this repo to GitHub
2. In Render, New, Blueprint
3. Select the repo
4. Deploy

Option B, Web Service
1. New, Web Service
2. Connect your repo
3. Build Command: npm install
4. Start Command: npm start
5. Deploy

Render sets PORT automatically. The server listens on process.env.PORT.

## Edit questions
Open data/quizzes.json and change questions, options, correctIndex.

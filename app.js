const express = require("express");
const jwt = require("jsonwebtoken");
const bodyParse = require("body-parser");
const bcrypt = require("bcrypt");
const {v4:uuidv4} = require("uuid");
const axios = require("axios");
const app = express();
const multer = require("multer");
const upload = multer({limits:{fileSize:5*1024*1024}});
const port = 3000;
app.use(express.urlencoded({ extended: true }));
require('dotenv').config();

app.use(bodyParse.json());
const GEMINI_API_KEY = process.env.GEMINI_API_KEY
const GEMINI_MODEL = process.env.GEMINI_MODEL
const JWT_SECRET = process.env.JWT_SECRET || "Yj82vP9wQx$3mZ@kR7*eL!hF2^uT0sN5j#XaWqC1o&VdHr9"
const SERVER_BASE_URL = process.env.SERVER_BASE_URL

const users = {};
const responses = {};
const forms = {};

function authMiddleware(req,res,next){
    const authHeader = req.headers.authorization;
    if(! authHeader) return res.status(404).json({error:"Header is missing"});
    const token = authHeader.split(' ')[1];
    if(!token) return res.status(404).json({error:'Token is missing'});
    try{
        const payload = jwt.verify(token,JWT_SECRET);
        req.user = payload;
        next();
    }catch{
        res.status(404).json({error:'Invalid token'});
    }
}

//for user registration
app.post("/users/register",async(req,res)=>{
    const {username,password} = req.body; 
    if(!username || !password) return res.status(404).json({error:'Username and Password req'});
    if(Object.values(users).find(u => u.username === username)){
        return res.status(404).json({error:'Username Already exists'});
    }
    const passwordHash  = await bcrypt.hash(password,10);
    const id = uuidv4();
    users[id] = {id,username,passwordHash };
    const token = jwt.sign({userId:id,username},JWT_SECRET,{expiresIn:'1d'});
    res.json({message:'User Registered',token});
});


app.post("/users/login",async(req,res)=>{
    const {username,password} = req.body;
    const user = Object.values(users).find(u=>u.username === username);
    if(!user) return res.status(404).json({error:'Invalid username or password'});
    const valid = await bcrypt.compare(password,user.passwordHash);
    if(!valid) return res.status(404).json({error:'Invalid username or password'});
    const token = jwt.sign({userId:user.id,username:user.username},JWT_SECRET,{expiresIn : '1d'});
    res.json({message:'Login Successful',token});
});

app.post("/users/ai-form-gen", authMiddleware, async (req, res) => {
  const { prompt } = req.body;
  if (!prompt) return res.status(404).json("Prompt is require");

  const aiprompt = `you are a form generator. Based on following description generate a JSON object representing a form with:
  - title
  - description
  - questions (each with id,type,question text ,required,validation rule ,options if requierd)
  - sections (optional)
  - theme (optional)

  Description :${prompt}
  Respond ONLY with JSON.
  `;

  function extractJSON(text) {
    const match = text.match(/```json([\s\S]*?)```/);
    if (match) {
      return JSON.parse(match[1].trim());
    }
    return JSON.parse(text);
  }

  try {
    const response = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
      {
        contents: [
          {
            role: "user",
            parts: [{ text: aiprompt }],
          },
        ],
      },
      {
        headers: { "Content-Type": "application/json" },
      }
    );

    console.log("Status:", response.status);
    console.log("Headers:", response.headers);
    console.log("Full AI response data:", JSON.stringify(response.data, null, 2));

    const aiText =
      response.data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

    if (!aiText) {
      return res.status(500).json({ error: "No AI text found in response" });
    }

    let formdata;
    try {
      formdata = extractJSON(aiText);
    } catch (error) {
      console.error("AI form generation parse error:", aiText);
      return res.status(500).json({ error: "Failed to parse AI response" });
    }

    // assign ids
    const formid = uuidv4();
    formdata.id = formid;
    formdata.ownerId = req.user.userId;
    formdata.questions = formdata.questions || [];
    formdata.sections = formdata.sections || [];
    formdata.theme = formdata.theme || {};

    formdata.questions = formdata.questions.map((q, i) => ({
      id: q.id || `q${i + 1}`,
      ...q,
    }));
    forms[formid] = formdata;
    responses[formid] = [];

    formdata.shareableLink = `${SERVER_BASE_URL}/forms/${formid}/fill`;
    res.json(formdata);
  } catch (error) {
    console.log("AI generation error:", error.response?.data || error.message);
    res.status(500).json({ error: "AI Form generation failed" });
  }
});


//to crearte an empty form
app.post("/forms",authMiddleware,(req,res)=>{
  const {title,description} = req.body;
  if(!title) return res.status(400).json({error:'Title is require'});

  const id = uuidv4();
  forms[id] = {
    id,
    ownerId:req.user.userId,
    title,
    description: description ||"",
    questions:[],
    sections:[],
    theme:{},
    
  }
  responses[id] = [];
  res.json({...forms[id],shareableLink:`${SERVER_BASE_URL}/forms/${id}/fill`})
});

//get all the forms of logged in user
app.get("/forms",authMiddleware,(req,res)=>{
  const userform = Object.values(forms).filter(f=>f.ownerId === req.user.userId);
  res.json(userform.map(f=>({...f,shareableLink: `${SERVER_BASE_URL}/forms/${f.id}/fill`})))
});

//get a form by it's id
app.get("/forms/:formid",authMiddleware,(req,res)=>{
  const formId = req.params.formid;
  const form = forms[formId];
  if(!form) return res.status(404).json({error:'Form Not Founded'});
  if(form.ownerId !== req.user.userId) return res.status(403).json({error:'Forbidden'});
  res.json({...form,shareableLink:`${SERVER_BASE_URL}/forms/${form.id}/fill`});
});

// edit form's title,description,theme
app.put("/forms/:formid",authMiddleware,(req,res)=>{
  const form = forms[req.params.formid];
  if(!form) return res.status(404).json({error:'form not founded'});
  if(form.ownerId !== req.user.userId) return res.status(403).json({erro:'Forbidden'});
  const {title,description,theme} = req.body;
  if(title!==undefined) form.title = title;
  if(description !== undefined) form.description = description;
  if(theme !== undefined) form.theme = theme;
  res.json(form);
});

app.post("/forms/:formId/questions",authMiddleware,(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});
  if(form.ownerId !== req.user.userId) return res.status(403).json({error:'Forbidden'});
  const{type,questionText,required,options,sectionId,validation} = req.body;
  const validTypes = ['short_answer','paragraph','multiple_choice','checkboxes','dropdown','date','time','file_upload','email','number'];
  if(! validTypes.includes(type)) {
    return res.status(400).json({error:'Invalid question type'});
  }
  if(! questionText) return res.status(400).json({error:'Pleas Enter the questiontext'});

  const question = {
    id:uuidv4(),
    type,
    questionText,
    required : !!required,
    options : options || [],
    validation:validation|| {},
  };
  if(sectionId){
    const section = form.sections.find(s=>s.id === sectionId);
    if(!section)return res.status(404).json({error:'Section not founded'});
    section.questions = section.questions || [];
    section.questions.push(question);
  }else{
    form.questions.push(question);
  }
  res.json(question);
});

app.put("/forms/:formId/questions/:questionId",authMiddleware,(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});
  if(form.ownerId !== req.user.userId) return res.status(404).json({error:'Forbidden'});

  const {questionId} = req.params;
  let question = form.questions.find(q=>q.id === questionId);
  if(! question){
    for(const section of form.sections){
      question = (section.question || []).find(q=>q.id === questionId);
      if(question) break;
    }
  }
  if(!question) return res.status(404).json({error:'Question not founded'});
  const{questionText,options,required,validation} = req.body;
  if(questionText !== undefined) question.questionText = questionText;
  if(options !== undefined) question.options = options;
  if(required !== undefined) question.required = required;
  if(validation !== undefined) question.validation = validation;

  res.json(question);
});

app.delete("/forms/:formId/questions/:questionId",authMiddleware,(req,res)=>{
  const {questionId} = req.params;
  const form  = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});
  if(form.ownerId !== req.user.userId) return res.status(404).json({error:'Forbidden'});
  let removed = false;
  const questionIndex = form.questions.findIndex(q=>q.id === questionId);
  if(questionIndex !== -1){
    form.questions.splice(questionIndex,1);
    removed=true;
  }else{
    for(const section of form.sections){
      const idx = (section.questions ||[]).findIndex(q=>q.id === questionId);
      if(idx !== -1){
        section.questions.splice(idx,1);
        removed=true;
        break;
      }
    }
  }

  if(!removed)return res.status(404).json({error:'Question not founded'});
  res.json({message:'Question deleted'});
});

//add section
app.post("/forms/:formId/sections",authMiddleware,(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});
  if(form.ownerId !== req.user.userId) return res.status(404).json({error:'Forbidden'});

  const {title,description} = req.body;
  if(!title) return res.status(400).json({error:'Title is require'});
  const section={
    id:uuidv4(),
    title,
    description:description,
    questions:[]
  };
  form.sections.push(section);
  res.json(section);
});

//edit section
app.put("/forms/:formId/sections/:sectionId",authMiddleware,(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});
  if(form.ownerId!== req.user.userId) return res.status(403).json({error:'Forbidden'});
  const section = form.sections.find(s=>s.id === req.params.sectionId);
  if(!section) return res.status(404).json({error:'section not founded'});

  const {title,description} = req.body;
  if(title!== undefined) section.title = title;
  if(description !== undefined) section.description = description;

  res.json(section);
});

app.delete("/forms/:formId/sections/:sectionId",authMiddleware,(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});
  if(form.ownerId !== req.user.userId) return res.status(404).json({error:'Forbidden'});
  const idx = form.sections.findIndex(s=>s.id === req.params.sectionId);
  if(idx === -1) return res.status(404).json({error:'section not founded'});
  form.sections.splice(idx,1);
  res.json({message:'section deleted'});
});

//preview form(public)
app.get("/forms/:formId/preview",(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json('Form not Founded');

  const {ownerId,...publicForm} = form;
  res.json(publicForm);
});

app.get("/forms/:formId/fill",(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(404).json({error:'Form not founded'});

  const {ownerId,...publicForm} = form;
  res.json(publicForm);
});

app.post("/forms/:formId/responses", upload.any(), (req, res) => {
  const form = forms[req.params.formId];
  if (!form) return res.status(404).json({ error: "Form not found" });

  let answers = req.body.answers;
  if (typeof answers === "string") {
    try {
      answers = JSON.parse(answers);
    } catch {
      return res.status(400).json({ error: "Invalid answers JSON" });
    }
  }
  if (!answers) return res.status(400).json({ error: "Answers required" });


  const allQuestions = [...form.questions];
  form.sections.forEach((s) => {
    if (s.questions) allQuestions.push(...s.questions);
  });


  for (const q of allQuestions) {
    if (q.required) {
      if (
        answers[q.id] === undefined ||
        answers[q.id] === "" ||
        answers[q.id] === null
      ) {
        return res
          .status(400)
          .json({ error: `Answer required for question ${q.questionText}` });
      }
    }
  }


  for (const q of allQuestions) {
    const val = answers[q.id];
    if (val === null || val === undefined) continue;

    if (q.validation) {
      
      if (q.type === "text" || q.type === "email" || q.type === "number") {
        if (q.validation.format === "email") {
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(val)) {
            return res.status(400).json({
              error: `Invalid email format for question ${q.questionText}`,
            });
          }
        }
        if (q.validation.format === "number") {
          if (isNaN(val)) {
            return res.status(400).json({
              error: `Answer must be a number for question ${q.questionText}`,
            });
          }
        }
        if (q.validation.minLength && val.length < q.validation.minLength) {
          return res.status(400).json({
            error: `Answer is too short for question ${q.questionText}`,
          });
        }
        if (q.validation.maxLength && val.length > q.validation.maxLength) {
          return res.status(400).json({
            error: `Answer is too long for question ${q.questionText}`,
          });
        }
      }

      
      if (q.type === "multiple_choice") {
        if (Array.isArray(val)) {
          for (const choice of val) {
            if (!q.options.includes(choice)) {
              return res.status(400).json({
                error: `Invalid option "${choice}" for question ${q.questionText}`,
              });
            }
          }
        } else {
          if (!q.options.includes(val)) {
            return res.status(400).json({
              error: `Invalid option "${val}" for question ${q.questionText}`,
            });
          }
        }
      }
    }
  }

 
  if (req.files && req.files.length > 0) {
    for (const file of req.files) {
      const q = allQuestions.find((q) => q.id === file.fieldname);
      if (!q) continue;

      if (
        q.validation.allowedTypes &&
        !q.validation.allowedTypes.includes(file.mimetype)
      ) {
        return res.status(400).json({
          error: `Invalid file type for question ${q.questionText}`,
        });
      }
      if (q.validation.maxSize && file.size > q.validation.maxSize) {
        return res.status(400).json({
          error: `File too large for question ${q.questionText}`,
        });
      }

      // store file info in answer
      answers[file.fieldname] = {
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        buffer: file.buffer.toString("base64"),
      };
    }
  }

  
  const responseId = uuidv4();
  const responseObj = {
    responseId,
    answers,
    submittedAt: new Date().toISOString(),
  };

  if (!responses[form.id]) responses[form.id] = [];
  responses[form.id].push(responseObj);

  res.json({ message: "Response Submitted", responseObj });
});


app.get("/forms/:formId/responses",authMiddleware,(req,res)=>{
  const form = forms[req.params.formId];
  if(!form) return res.status(400).json({error:'Form Not Founded'});
  if(form.ownerId !== req.user.userId) return res.status(404).json({error:'Forbidden'});

  res.json(responses[form.id]|| []);
});
app.put("/forms/:formId/responses/:responseId", authMiddleware, (req, res) => {
  const form = forms[req.params.formId];
  if (!form) return res.status(404).json({ error: "Form not found" });
  if (form.ownerId !== req.user.userId) return res.status(403).json({ error: "Forbidden" });

  const { responseId } = req.params;
  const formResponses = responses[form.id] || [];
  const responseObj = formResponses.find(r => r.responseId === responseId);
  if (!responseObj) return res.status(404).json({ error: "Response not found" });

  let { answers } = req.body;
  if (!answers) return res.status(400).json({ error: "Answers are required" });

  const allQuestions = [...form.questions];
  form.sections.forEach(s => {
    if (s.questions) allQuestions.push(...s.questions);
  });

  for (const q of allQuestions) {
    const val = answers[q.id];
    if (q.required && (val === undefined || val === null || val === "")) {
      return res.status(400).json({ error: `Answer required for question ${q.questionText}` });
    }
    if (q.validation && val !== undefined && val !== null) {
      if (q.type === "text" || q.type === "email" || q.type === "number") {
        if (q.validation.format === "email") {
          const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (!emailRegex.test(val)) {
            return res.status(400).json({ error: `Invalid email format for question ${q.questionText}` });
          }
        }
        if (q.validation.format === "number") {
          if (isNaN(val)) {
            return res.status(400).json({ error: `Answer must be a number for question ${q.questionText}` });
          }
        }
        if (q.validation.minLength && val.length < q.validation.minLength) {
          return res.status(400).json({ error: `Answer is too short for question ${q.questionText}` });
        }
        if (q.validation.maxLength && val.length > q.validation.maxLength) {
          return res.status(400).json({ error: `Answer is too long for question ${q.questionText}` });
        }
      }
      if (q.type === "multiple_choice") {
        if (Array.isArray(val)) {
          for (const choice of val) {
            if (!q.options.includes(choice)) {
              return res.status(400).json({ error: `Invalid option "${choice}" for question ${q.questionText}` });
            }
          }
        } else {
          if (!q.options.includes(val)) {
            return res.status(400).json({ error: `Invalid option "${val}" for question ${q.questionText}` });
          }
        }
      }
    }
  }

  responseObj.answers = { ...responseObj.answers, ...answers };
  responseObj.updatedAt = new Date().toISOString();

  res.json({ message: "Response Updated", response: responseObj });
});


app.get("/",(req,res)=>{
    res.send("working");
});
app.listen(port,()=>{
    console.log(`Server is listing on ${port}`)
});
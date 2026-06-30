require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);

const User = require('./models/User');
const Post = require('./models/Post');
const Chat = require('./models/Chat');
const Message = require('./models/Message');
const Story = require('./models/Story');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// =======================
// UPLOAD FOLDERS
// =======================

const uploadsRoot = path.join(__dirname, 'uploads');
const profileUploadsDir = path.join(uploadsRoot, 'profiles');
const postUploadsDir = path.join(uploadsRoot, 'posts');
const storyUploadsDir = path.join(uploadsRoot, 'stories');

[uploadsRoot, profileUploadsDir, postUploadsDir, storyUploadsDir].forEach((dir) => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

app.use('/uploads', express.static(uploadsRoot));

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log('🔌 Connected to MongoDB Atlas Successfully!'))
  .catch((err) => console.error('❌ Database connection error:', err));

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

const storage = new CloudinaryStorage({
  cloudinary,
  params: async (req, file) => {
    let folder = 'instagram_clone/posts';

    if (file.fieldname === 'profileImage') {
      folder = 'instagram_clone/profiles';
    } else if (file.fieldname === 'storyMedia') {
      folder = 'instagram_clone/stories';
    }

    return {
      folder,
      resource_type: 'auto',
      public_id: `${Date.now()}-${Math.round(Math.random() * 1e9)}`,
    };
  },
});

const fileFilter = (req, file, cb) => {
  const allowedImageTypes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
  ];

  const allowedVideoTypes = [
    'video/mp4',
    'video/mov',
    'video/quicktime',
    'video/webm',
  ];

  if ([...allowedImageTypes, ...allowedVideoTypes].includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Only image and video files are allowed.'), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 100 * 1024 * 1024,
  },
});

async function getPopulatedUser(userId) {
  if (!isValidObjectId(userId)) return null;

  return User.findById(userId)
    .select('-password')
    .populate('followers', 'username email bio profileImageUrl followers following')
    .populate('following', 'username email bio profileImageUrl followers following');
}

async function getPopulatedPost(postId) {
  if (!isValidObjectId(postId)) return null;

  return Post.findById(postId)
    .populate('user', 'username email bio profileImageUrl')
    .populate('likes', 'username email bio profileImageUrl')
    .populate('comments.user', 'username email bio profileImageUrl');
}

async function getPopulatedStory(storyId) {
  if (!isValidObjectId(storyId)) return null;

  return Story.findById(storyId)
    .populate('user', 'username email bio profileImageUrl')
    .populate('viewers.user', 'username email bio profileImageUrl');
}

async function getPopulatedMessage(messageId) {
  if (!isValidObjectId(messageId)) return null;

  return Message.findById(messageId)
    .populate('sender', 'username email profileImageUrl')
    .populate('receiver', 'username email profileImageUrl')
    .populate({
      path: 'sharedPost',
      populate: [
        {
          path: 'user',
          select: 'username email bio profileImageUrl',
        },
        {
          path: 'likes',
          select: 'username email bio profileImageUrl',
        },
        {
          path: 'comments.user',
          select: 'username email bio profileImageUrl',
        },
      ],
    });
}

function formatChat(chat, currentUserId) {
  const chatObj = chat.toObject ? chat.toObject() : chat;

  const otherUser = chatObj.participants.find(
    (user) => user._id.toString() !== currentUserId.toString()
  );

  return {
    ...chatObj,
    otherUser,
  };
}

async function findOrCreateChat(currentUserId, targetUserId) {
  let chat = await Chat.findOne({
    participants: {
      $all: [currentUserId, targetUserId],
      $size: 2,
    },
  }).populate('participants', 'username email bio profileImageUrl followers following');

  if (!chat) {
    chat = await Chat.create({
      participants: [currentUserId, targetUserId],
      lastMessage: '',
      lastMessageAt: null,
    });

    chat = await Chat.findById(chat._id).populate(
      'participants',
      'username email bio profileImageUrl followers following'
    );
  }

  return chat;
}

// =======================
// AUTH ROUTES
// =======================

// REGISTER
app.post('/api/users/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password) {
      return res.status(400).json({ error: 'All fields are required.' });
    }

    const userExists = await User.findOne({
      $or: [{ email: email.toLowerCase() }, { username }],
    });

    if (userExists) {
      return res.status(400).json({ error: 'Username or Email already taken.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const newUser = new User({
      username,
      email: email.toLowerCase(),
      password: hashedPassword,
      bio: '',
      profileImageUrl: '',
      followers: [],
      following: [],
    });

    await newUser.save();

    const user = await getPopulatedUser(newUser._id);

    res.status(201).json({
      message: 'Account created successfully!',
      user: {
        ...user.toObject(),
        id: user._id,
      },
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Server error during registration.' });
  }
});

// LOGIN
app.post('/api/users/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const existingUser = await User.findOne({
      email: email.toLowerCase(),
    });

    if (!existingUser) {
      return res.status(400).json({ error: 'Invalid Email or Password.' });
    }

    const isMatch = await bcrypt.compare(password, existingUser.password);

    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid Email or Password.' });
    }

    const user = await getPopulatedUser(existingUser._id);

    res.status(200).json({
      message: 'Login successful!',
      user: {
        ...user.toObject(),
        id: user._id,
      },
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Server error during login.' });
  }
});

// =======================
// USER ROUTES
// =======================

// SEARCH USERS
app.get('/api/users/search', async (req, res) => {
  try {
    const query = (req.query.query || '').trim();
    const currentUserId = req.query.currentUserId;

    if (!query) return res.json([]);

    const filter = {
      username: {
        $regex: query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        $options: 'i',
      },
    };

    if (currentUserId && isValidObjectId(currentUserId)) {
      filter._id = { $ne: currentUserId };
    }

    const users = await User.find(filter)
      .select('-password')
      .populate('followers', 'username email bio profileImageUrl followers following')
      .populate('following', 'username email bio profileImageUrl followers following');

    res.json(users);
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: 'Server error during search.' });
  }
});

// GET USER BY ID
app.get('/api/users/:id', async (req, res) => {
  try {
    const userId = req.params.id;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: 'Invalid user id.' });
    }

    const user = await getPopulatedUser(userId);

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    res.json({
      ...user.toObject(),
      id: user._id,
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Server error while fetching user.' });
  }
});

// UPDATE PROFILE WITH OPTIONAL PROFILE IMAGE
app.put('/api/users/update-profile', upload.single('profileImage'), async (req, res) => {
  try {
    const { userId, username, bio } = req.body;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    const updateData = {
      username,
      bio,
    };

    if (req.file) {
      updateData.profileImageUrl = req.file.path;
    }

    const updatedUser = await User.findByIdAndUpdate(userId, updateData, {
      new: true,
      runValidators: true,
    })
      .select('-password')
      .populate('followers', 'username email bio profileImageUrl followers following')
      .populate('following', 'username email bio profileImageUrl followers following');

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    res.json({
      success: true,
      user: {
        ...updatedUser.toObject(),
        id: updatedUser._id,
      },
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Profile modification error.',
    });
  }
});

// FOLLOW / UNFOLLOW
app.post('/api/users/follow', async (req, res) => {
  try {
    const { currentUserId, targetUserId } = req.body;

    if (!isValidObjectId(currentUserId) || !isValidObjectId(targetUserId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (currentUserId === targetUserId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot follow yourself.',
      });
    }

    const currentUser = await User.findById(currentUserId);
    const targetUser = await User.findById(targetUserId);

    if (!currentUser || !targetUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    const isFollowing = currentUser.following.some(
      (id) => id.toString() === targetUserId
    );

    if (isFollowing) {
      currentUser.following.pull(targetUserId);
      targetUser.followers.pull(currentUserId);
    } else {
      currentUser.following.addToSet(targetUserId);
      targetUser.followers.addToSet(currentUserId);
    }

    await currentUser.save();
    await targetUser.save();

    const freshCurrentUser = await getPopulatedUser(currentUserId);
    const freshTargetUser = await getPopulatedUser(targetUserId);

    res.json({
      success: true,
      isFollowing: !isFollowing,
      currentUser: {
        ...freshCurrentUser.toObject(),
        id: freshCurrentUser._id,
      },
      targetUser: {
        ...freshTargetUser.toObject(),
        id: freshTargetUser._id,
      },
    });
  } catch (error) {
    console.error('Follow error:', error);
    res.status(500).json({
      success: false,
      error: 'Follow action failed.',
    });
  }
});

// =======================
// POST ROUTES
// =======================

// UPLOAD POST IMAGE OR VIDEO
app.post('/api/posts/upload', upload.single('media'), async (req, res) => {
  try {
    const { userId, caption, mediaType } = req.body;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'Please upload an image or video.',
      });
    }

    const userExists = await User.findById(userId);

    if (!userExists) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    let finalMediaType = mediaType;

    if (!finalMediaType) {
      finalMediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    }

    if (!['image', 'video'].includes(finalMediaType)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid media type.',
      });
    }

    const newPost = await Post.create({
      user: userId,
      caption: caption || '',
      mediaUrl: req.file.path,
      mediaType: finalMediaType,
      likes: [],
      views: [],
      comments: [],
    });

    const populatedPost = await getPopulatedPost(newPost._id);

    res.status(201).json({
      success: true,
      post: populatedPost,
    });
  } catch (error) {
    console.error('Upload post error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Post upload failed.',
    });
  }
});

// HOME FEED - ALL MEDIA
app.get('/api/posts/feed', async (req, res) => {
  try {
    const posts = await Post.find({})
      .sort({ createdAt: -1 })
      .populate('user', 'username email bio profileImageUrl')
      .populate('likes', 'username email bio profileImageUrl')
      .populate('comments.user', 'username email bio profileImageUrl');

    res.json(posts);
  } catch (error) {
    console.error('Feed error:', error);
    res.json([]);
  }
});

// REELS - ONLY VIDEOS
app.get('/api/posts/reels', async (req, res) => {
  try {
    const reels = await Post.find({ mediaType: 'video' })
      .sort({ createdAt: -1 })
      .populate('user', 'username email bio profileImageUrl')
      .populate('likes', 'username email bio profileImageUrl')
      .populate('comments.user', 'username email bio profileImageUrl');

    res.json(reels);
  } catch (error) {
    console.error('Reels error:', error);
    res.json([]);
  }
});

// GET POSTS OF ONE USER
app.get('/api/posts/user/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ error: 'Invalid user id.' });
    }

    const posts = await Post.find({ user: userId })
      .sort({ createdAt: -1 })
      .populate('user', 'username email bio profileImageUrl')
      .populate('likes', 'username email bio profileImageUrl')
      .populate('comments.user', 'username email bio profileImageUrl');

    res.json(posts);
  } catch (error) {
    console.error('User posts error:', error);
    res.json([]);
  }
});

// LIKE / UNLIKE POST OR REEL
app.post('/api/posts/:postId/like', async (req, res) => {
  try {
    const { postId } = req.params;
    const { userId } = req.body;

    if (!isValidObjectId(postId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid post id or user id.',
      });
    }

    const post = await Post.findById(postId);

    if (!post) {
      return res.status(404).json({
        success: false,
        error: 'Post not found.',
      });
    }

    const alreadyLiked = post.likes.some(
      (id) => id.toString() === userId
    );

    if (alreadyLiked) {
      post.likes.pull(userId);
    } else {
      post.likes.addToSet(userId);
    }

    await post.save();

    const populatedPost = await getPopulatedPost(postId);

    res.json({
      success: true,
      isLiked: !alreadyLiked,
      post: populatedPost,
    });
  } catch (error) {
    console.error('Like error:', error);
    res.status(500).json({
      success: false,
      error: 'Like action failed.',
    });
  }
});

// ADD COMMENT TO POST OR REEL
app.post('/api/posts/:postId/comment', async (req, res) => {
  try {
    const { postId } = req.params;
    const { userId, text } = req.body;

    if (!isValidObjectId(postId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid post id or user id.',
      });
    }

    if (!text || !text.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Comment cannot be empty.',
      });
    }

    const post = await Post.findById(postId);

    if (!post) {
      return res.status(404).json({
        success: false,
        error: 'Post not found.',
      });
    }

    post.comments.push({
      user: userId,
      text: text.trim(),
      createdAt: new Date(),
    });

    await post.save();

    const populatedPost = await getPopulatedPost(postId);

    res.json({
      success: true,
      post: populatedPost,
    });
  } catch (error) {
    console.error('Comment error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not add comment.',
    });
  }
});

// GET ONE POST
app.get('/api/posts/:postId', async (req, res) => {
  try {
    const { postId } = req.params;

    if (!isValidObjectId(postId)) {
      return res.status(400).json({
        error: 'Invalid post id.',
      });
    }

    const post = await getPopulatedPost(postId);

    if (!post) {
      return res.status(404).json({
        error: 'Post not found.',
      });
    }

    res.json(post);
  } catch (error) {
    console.error('Get post error:', error);
    res.status(500).json({
      error: 'Could not fetch post.',
    });
  }
});

// =======================
// STORY ROUTES
// =======================

// UPLOAD STORY IMAGE OR VIDEO
app.post('/api/stories/upload', upload.single('storyMedia'), async (req, res) => {
  try {
    const { userId, mediaType } = req.body;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: 'Please upload a story image or video.',
      });
    }

    const userExists = await User.findById(userId);

    if (!userExists) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    let finalMediaType = mediaType;

    if (!finalMediaType) {
      finalMediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    }

    if (!['image', 'video'].includes(finalMediaType)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story media type.',
      });
    }

    const newStory = await Story.create({
      user: userId,
      mediaUrl: req.file.path,
      mediaType: finalMediaType,
      viewers: [],
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    const populatedStory = await getPopulatedStory(newStory._id);

    res.status(201).json({
      success: true,
      story: populatedStory,
    });
  } catch (error) {
    console.error('Upload story error:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Story upload failed.',
    });
  }
});

// GET STORIES FEED OF CURRENT USER + FOLLOWING USERS
app.get('/api/stories/feed/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        error: 'Invalid user id.',
      });
    }

    const currentUser = await User.findById(userId).select('following');

    if (!currentUser) {
      return res.status(404).json({
        error: 'User not found.',
      });
    }

    const allowedUserIds = [
      currentUser._id,
      ...currentUser.following,
    ];

    const stories = await Story.find({
      user: { $in: allowedUserIds },
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: 1 })
      .populate('user', 'username email bio profileImageUrl')
      .populate('viewers.user', 'username email bio profileImageUrl');

    const groupedStoriesMap = new Map();

    stories.forEach((story) => {
      const storyObj = story.toObject();
      const ownerId = storyObj.user._id.toString();

      if (!groupedStoriesMap.has(ownerId)) {
        groupedStoriesMap.set(ownerId, {
          user: storyObj.user,
          stories: [],
        });
      }

      groupedStoriesMap.get(ownerId).stories.push(storyObj);
    });

    res.json(Array.from(groupedStoriesMap.values()));
  } catch (error) {
    console.error('Story feed error:', error);
    res.json([]);
  }
});

// GET STORIES OF ONE USER
app.get('/api/stories/user/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({
        error: 'Invalid user id.',
      });
    }

    const stories = await Story.find({
      user: userId,
      expiresAt: { $gt: new Date() },
    })
      .sort({ createdAt: 1 })
      .populate('user', 'username email bio profileImageUrl')
      .populate('viewers.user', 'username email bio profileImageUrl');

    res.json(stories);
  } catch (error) {
    console.error('User stories error:', error);
    res.json([]);
  }
});

// MARK STORY AS VIEWED
app.post('/api/stories/:storyId/view', async (req, res) => {
  try {
    const { storyId } = req.params;
    const { userId } = req.body;

    if (!isValidObjectId(storyId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story id or user id.',
      });
    }

    const story = await Story.findById(storyId);

    if (!story) {
      return res.status(404).json({
        success: false,
        error: 'Story not found.',
      });
    }

    const alreadyViewed = story.viewers.some(
      (viewer) => viewer.user.toString() === userId
    );

    if (!alreadyViewed) {
      story.viewers.push({
        user: userId,
        viewedAt: new Date(),
      });

      await story.save();
    }

    const populatedStory = await getPopulatedStory(storyId);

    res.json({
      success: true,
      story: populatedStory,
    });
  } catch (error) {
    console.error('Story view error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not mark story as viewed.',
    });
  }
});

// GET STORY VIEWERS
app.get('/api/stories/:storyId/viewers', async (req, res) => {
  try {
    const { storyId } = req.params;

    if (!isValidObjectId(storyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story id.',
      });
    }

    const story = await getPopulatedStory(storyId);

    if (!story) {
      return res.status(404).json({
        success: false,
        error: 'Story not found.',
      });
    }

    res.json({
      success: true,
      viewers: story.viewers,
    });
  } catch (error) {
    console.error('Story viewers error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not fetch story viewers.',
    });
  }
});

// DELETE OWN STORY
app.delete('/api/stories/:storyId', async (req, res) => {
  try {
    const { storyId } = req.params;
    const { userId } = req.body;

    if (!isValidObjectId(storyId) || !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid story id or user id.',
      });
    }

    const story = await Story.findById(storyId);

    if (!story) {
      return res.status(404).json({
        success: false,
        error: 'Story not found.',
      });
    }

    if (story.user.toString() !== userId) {
      return res.status(403).json({
        success: false,
        error: 'You can delete only your own story.',
      });
    }

    await Story.findByIdAndDelete(storyId);

    res.json({
      success: true,
      message: 'Story deleted successfully.',
    });
  } catch (error) {
    console.error('Delete story error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not delete story.',
    });
  }
});

// =======================
// CHAT + MESSAGE ROUTES
// =======================

// START OR OPEN CHAT
app.post('/api/chats/start', async (req, res) => {
  try {
    const { currentUserId, targetUserId } = req.body;

    if (!isValidObjectId(currentUserId) || !isValidObjectId(targetUserId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid user id.',
      });
    }

    if (currentUserId === targetUserId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot message yourself.',
      });
    }

    const currentUser = await User.findById(currentUserId);
    const targetUser = await User.findById(targetUserId);

    if (!currentUser || !targetUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    const chat = await findOrCreateChat(currentUserId, targetUserId);

    res.json({
      success: true,
      chat: formatChat(chat, currentUserId),
    });
  } catch (error) {
    console.error('Start chat error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not start chat.',
    });
  }
});

// GET ALL CHATS OF A USER
app.get('/api/chats/:currentUserId', async (req, res) => {
  try {
    const { currentUserId } = req.params;

    if (!isValidObjectId(currentUserId)) {
      return res.status(400).json({
        error: 'Invalid user id.',
      });
    }

    const chats = await Chat.find({
      participants: currentUserId,
    })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .populate('participants', 'username email bio profileImageUrl followers following');

    const formattedChats = chats.map((chat) => formatChat(chat, currentUserId));

    res.json(formattedChats);
  } catch (error) {
    console.error('Get chats error:', error);
    res.status(500).json({
      error: 'Could not fetch chats.',
    });
  }
});

app.get('/api/messages/:chatId', async (req, res) => {
  try {
    const { chatId } = req.params;

    if (!isValidObjectId(chatId)) {
      return res.status(400).json({
        error: 'Invalid chat id.',
      });
    }

    const messages = await Message.find({
      chat: chatId,
    })
      .sort({ createdAt: 1 })
      .populate('sender', 'username email profileImageUrl')
      .populate('receiver', 'username email profileImageUrl')
      .populate({
        path: 'sharedPost',
        populate: [
          {
            path: 'user',
            select: 'username email bio profileImageUrl',
          },
          {
            path: 'likes',
            select: 'username email bio profileImageUrl',
          },
          {
            path: 'comments.user',
            select: 'username email bio profileImageUrl',
          },
        ],
      });

    res.json(messages);
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({
      error: 'Could not fetch messages.',
    });
  }
});

// SEND TEXT MESSAGE
app.post('/api/messages/send', async (req, res) => {
  try {
    const { chatId, senderId, text } = req.body;

    if (!isValidObjectId(chatId) || !isValidObjectId(senderId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid chat id or sender id.',
      });
    }

    if (!text || text.trim().isEmpty) {
      return res.status(400).json({
        success: false,
        error: 'Message cannot be empty.',
      });
    }

    const chat = await Chat.findById(chatId);

    if (!chat) {
      return res.status(404).json({
        success: false,
        error: 'Chat not found.',
      });
    }

    const isParticipant = chat.participants.some(
      (id) => id.toString() === senderId
    );

    if (!isParticipant) {
      return res.status(403).json({
        success: false,
        error: 'You are not part of this chat.',
      });
    }

    const receiverId = chat.participants.find(
      (id) => id.toString() !== senderId
    );

    const message = await Message.create({
      chat: chatId,
      sender: senderId,
      receiver: receiverId,
      messageType: 'text',
      text: text.trim(),
      sharedPost: null,
    });

    await Chat.findByIdAndUpdate(chatId, {
      lastMessage: text.trim(),
      lastMessageAt: new Date(),
    });

    const populatedMessage = await getPopulatedMessage(message._id);

    res.json({
      success: true,
      message: populatedMessage,
    });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not send message.',
    });
  }
});

// SEND POST TO A FRIEND CHAT
app.post('/api/messages/send-post', async (req, res) => {
  try {
    const { senderId, receiverId, postId } = req.body;

    if (
      !isValidObjectId(senderId) ||
      !isValidObjectId(receiverId) ||
      !isValidObjectId(postId)
    ) {
      return res.status(400).json({
        success: false,
        error: 'Invalid sender id, receiver id, or post id.',
      });
    }

    if (senderId === receiverId) {
      return res.status(400).json({
        success: false,
        error: 'You cannot send a post to yourself.',
      });
    }

    const sender = await User.findById(senderId);
    const receiver = await User.findById(receiverId);
    const post = await Post.findById(postId);

    if (!sender || !receiver || !post) {
      return res.status(404).json({
        success: false,
        error: 'Sender, receiver, or post not found.',
      });
    }

    const chat = await findOrCreateChat(senderId, receiverId);

    const message = await Message.create({
      chat: chat._id,
      sender: senderId,
      receiver: receiverId,
      messageType: 'post',
      text: 'Shared a post',
      sharedPost: postId,
    });

    await Chat.findByIdAndUpdate(chat._id, {
      lastMessage: 'Shared a post',
      lastMessageAt: new Date(),
    });

    const freshChat = await Chat.findById(chat._id).populate(
      'participants',
      'username email bio profileImageUrl followers following'
    );

    const populatedMessage = await getPopulatedMessage(message._id);

    res.json({
      success: true,
      chat: formatChat(freshChat, senderId),
      message: populatedMessage,
    });
  } catch (error) {
    console.error('Send post error:', error);
    res.status(500).json({
      success: false,
      error: 'Could not send post.',
    });
  }
});

app.use((error, req, res, next) => {
  if (error instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      error: error.message,
    });
  }

  if (error) {
    return res.status(400).json({
      success: false,
      error: error.message || 'Upload error.',
    });
  }

  next();
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 Server running on port ${PORT}`);
});
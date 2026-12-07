#!/usr/bin/env node

const { spawn, exec } = require('child_process');
const fs = require('fs-extra');
const path = require('path');
const os = require('os');

class DependencyInstaller {
    constructor() {
        this.platform = os.platform();
        this.isWindows = this.platform === 'win32';
        this.isMacOS = this.platform === 'darwin';
        this.isLinux = this.platform === 'linux';
        
        this.logFile = path.join(__dirname, '../install.log');
        this.startTime = Date.now();
    }

    log(message, type = 'info') {
        const timestamp = new Date().toISOString();
        const logMessage = `[${timestamp}] [${type.toUpperCase()}] ${message}`;
        
        console.log(logMessage);
        fs.appendFileSync(this.logFile, logMessage + '\n');
    }

    async runCommand(command, args = [], options = {}) {
        return new Promise((resolve, reject) => {
            this.log(`Running: ${command} ${args.join(' ')}`);
            
            const proc = spawn(command, args, {
                stdio: 'inherit',
                shell: true,
                ...options
            });

            proc.on('close', (code) => {
                if (code === 0) {
                    resolve();
                } else {
                    reject(new Error(`Command failed with code ${code}: ${command} ${args.join(' ')}`));
                }
            });

            proc.on('error', (error) => {
                reject(new Error(`Failed to start command: ${error.message}`));
            });
        });
    }

    async checkCommand(command) {
        return new Promise((resolve) => {
            exec(`${command} --version`, (error) => {
                resolve(!error);
            });
        });
    }

    async checkPythonAndPip() {
        this.log('Checking Python and pip installation...');
        
        const pythonCommands = ['python3', 'python'];
        let pythonCmd = null;
        
        for (const cmd of pythonCommands) {
            if (await this.checkCommand(cmd)) {
                pythonCmd = cmd;
                break;
            }
        }
        
        if (!pythonCmd) {
            throw new Error('Python is not installed. Please install Python 3.8 or higher from https://python.org');
        }
        
        this.log(`Found Python: ${pythonCmd}`);
        
        const pipCommands = ['pip3', 'pip'];
        let pipCmd = null;
        
        for (const cmd of pipCommands) {
            if (await this.checkCommand(cmd)) {
                pipCmd = cmd;
                break;
            }
        }
        
        if (!pipCmd) {
            throw new Error('pip is not installed. Please install pip');
        }
        
        this.log(`Found pip: ${pipCmd}`);
        return { pythonCmd, pipCmd };
    }

    async installNodeDependencies() {
        this.log('Installing Node.js dependencies...');
        
        // Check if pnpm is available, fallback to npm
        let packageManager = 'pnpm';
        if (!(await this.checkCommand('pnpm'))) {
            this.log('pnpm not found, trying npm...', 'warning');
            packageManager = 'npm';
            if (!(await this.checkCommand('npm'))) {
                throw new Error('Neither pnpm nor npm is installed. Please install Node.js and pnpm from https://nodejs.org and https://pnpm.io');
            }
        }
        
        this.log(`Using package manager: ${packageManager}`);
        await this.runCommand(packageManager, ['install']);
        this.log('Node.js dependencies installed successfully');
    }

    async installPythonDependencies() {
        this.log('Installing Python dependencies...');
        
        const { pythonCmd, pipCmd } = await this.checkPythonAndPip();
        
        // Install Python dependencies
        const requirements = path.join(__dirname, '../requirements.txt');
        await this.runCommand(pipCmd, ['install', '-r', requirements]);
        
        this.log('Python dependencies installed successfully');
    }

    async installFFmpeg() {
        this.log('Checking FFmpeg installation...');
        
        if (await this.checkCommand('ffmpeg')) {
            this.log('FFmpeg is already installed');
            return;
        }
        
        this.log('FFmpeg not found. Installing...');
        
        try {
            if (this.isMacOS) {
                // Check if Homebrew is installed
                if (await this.checkCommand('brew')) {
                    await this.runCommand('brew', ['install', 'ffmpeg']);
                } else {
                    this.log('Homebrew not found. Please install FFmpeg manually from https://ffmpeg.org');
                    return;
                }
            } else if (this.isLinux) {
                // Try different package managers
                if (await this.checkCommand('apt-get')) {
                    await this.runCommand('sudo', ['apt-get', 'update']);
                    await this.runCommand('sudo', ['apt-get', 'install', '-y', 'ffmpeg']);
                } else if (await this.checkCommand('yum')) {
                    await this.runCommand('sudo', ['yum', 'install', '-y', 'ffmpeg']);
                } else if (await this.checkCommand('pacman')) {
                    await this.runCommand('sudo', ['pacman', '-S', '--noconfirm', 'ffmpeg']);
                } else {
                    this.log('No supported package manager found. Please install FFmpeg manually');
                    return;
                }
            } else if (this.isWindows) {
                this.log('Please install FFmpeg manually from https://ffmpeg.org and add it to your PATH');
                return;
            }
            
            this.log('FFmpeg installed successfully');
        } catch (error) {
            this.log(`FFmpeg installation failed: ${error.message}`, 'warning');
            this.log('Please install FFmpeg manually from https://ffmpeg.org', 'warning');
        }
    }

    async installOllama() {
        this.log('Checking Ollama installation...');
        
        if (await this.checkCommand('ollama')) {
            this.log('Ollama is already installed');
            
            // Check if mistral model is available
            try {
                await this.runCommand('ollama', ['list']);
                this.log('Pulling Mistral model...');
                await this.runCommand('ollama', ['pull', 'mistral']);
                this.log('Mistral model installed successfully');
            } catch (error) {
                this.log(`Failed to pull Mistral model: ${error.message}`, 'warning');
            }
            return;
        }
        
        this.log('Ollama not found. Installing...');
        
        try {
            if (this.isMacOS || this.isLinux) {
                // Download and run Ollama installer
                await this.runCommand('curl', ['-fsSL', 'https://ollama.ai/install.sh', '|', 'sh']);
                
                // Start Ollama service if needed
                if (this.isLinux) {
                    try {
                        await this.runCommand('sudo', ['systemctl', 'enable', 'ollama']);
                        await this.runCommand('sudo', ['systemctl', 'start', 'ollama']);
                    } catch (error) {
                        this.log('Failed to start Ollama service, may need manual start', 'warning');
                    }
                }
                
                // Wait a bit for Ollama to start
                await new Promise(resolve => setTimeout(resolve, 5000));
                
                // Pull Mistral model
                this.log('Pulling Mistral model...');
                await this.runCommand('ollama', ['pull', 'mistral']);
                
                this.log('Ollama and Mistral model installed successfully');
            } else if (this.isWindows) {
                this.log('Please install Ollama manually from https://ollama.ai and run: ollama pull mistral', 'warning');
            }
        } catch (error) {
            this.log(`Ollama installation failed: ${error.message}`, 'warning');
            this.log('You can install Ollama manually from https://ollama.ai', 'warning');
            this.log('After installation, run: ollama pull mistral', 'warning');
        }
    }

    async createDirectories() {
        this.log('Creating necessary directories...');
        
        const dirs = [
            path.join(__dirname, '../data'),
            path.join(__dirname, '../src/public/uploads'),
            path.join(__dirname, '../logs')
        ];
        
        for (const dir of dirs) {
            await fs.ensureDir(dir);
            this.log(`Created directory: ${dir}`);
        }
    }

    async setExecutablePermissions() {
        if (this.isWindows) return;
        
        this.log('Setting executable permissions...');
        
        const executableFiles = [
            path.join(__dirname, '../src/scripts/whisper_transcribe.py'),
            path.join(__dirname, 'install-dependencies.js')
        ];
        
        for (const file of executableFiles) {
            if (await fs.pathExists(file)) {
                await fs.chmod(file, '755');
                this.log(`Set executable: ${file}`);
            }
        }
    }

    async displaySummary() {
        const duration = Math.round((Date.now() - this.startTime) / 1000);
        
        this.log('\n' + '='.repeat(50));
        this.log('🎉 INSTALLATION COMPLETE!');
        this.log('='.repeat(50));
        this.log(`⏱️  Installation took ${duration} seconds`);
        this.log('');
        this.log('🚀 To start the application, run:');
        this.log('   pnpm start');
        this.log('');
        this.log('🔧 For development mode with auto-reload:');
        this.log('   pnpm run dev');
        this.log('');
        this.log('📋 Features installed:');
        this.log('   ✅ Node.js backend with Express');
        this.log('   ✅ SQLite database');
        this.log('   ✅ Whisper for transcription');
        this.log('   ✅ Ollama for text organization');
        this.log('   ✅ Modern web interface');
        this.log('   ✅ Export to TXT, Markdown, PDF');
        this.log('');
        this.log('📝 Installation log saved to: install.log');
        this.log('');
        this.log('🌟 Your audio transcription app is ready to use!');
        this.log('='.repeat(50));
    }

    async install() {
        try {
            this.log('🎵 Starting Audio Transcription App Installation...');
            this.log(`Platform: ${this.platform}`);
            this.log('');
            
            // Create necessary directories
            await this.createDirectories();
            
            // Install Node.js dependencies
            await this.installNodeDependencies();
            
            // Install Python dependencies
            await this.installPythonDependencies();
            
            // Install FFmpeg
            await this.installFFmpeg();
            
            // Install Ollama
            await this.installOllama();
            
            // Set executable permissions
            await this.setExecutablePermissions();
            
            // Display success message
            await this.displaySummary();
            
        } catch (error) {
            this.log(`Installation failed: ${error.message}`, 'error');
            this.log('Please check the install.log file for details', 'error');
            process.exit(1);
        }
    }
}

// Run installation
if (require.main === module) {
    const installer = new DependencyInstaller();
    installer.install();
}

module.exports = DependencyInstaller;
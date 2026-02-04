/**
 * SDSS G型星光谱分析器 - 主交互脚本
 */

// 全局状态管理
const AppState = {
    currentFile: null,
    currentTarget: null,
    currentSpectrum: null,
    bookmarks: new Map(),
    settings: {
        showLines: true,
        lineColors: {},
        customLines: [],
        filters: {}
    },
    uiState: {
        activeTab: 'home',
        isLoading: false,
        selectedIndices: new Set()
    }
};

// 工具函数
const Utils = {
    formatNumber: (num, decimals = 4) => {
        if (num === null || num === undefined) return 'N/A';
        return parseFloat(num).toFixed(decimals);
    },
    
    formatCoordinate: (coord, type = 'ra') => {
        if (!coord) return 'N/A';
        const value = parseFloat(coord);
        if (type === 'ra') {
            return `${value.toFixed(4)}°`;
        } else {
            return `${value >= 0 ? '+' : ''}${value.toFixed(4)}°`;
        }
    },
    
    getSpectralTypeColor: (subclass) => {
        const colors = {
            'G0': '#ffcc00',
            'G2': '#ff9900',
            'G5': '#cc6600',
            'G8': '#996600',
            'default': '#0066cc'
        };
        return colors[subclass] || colors.default;
    },
    
    debounce: (func, wait) => {
        let timeout;
        return function executedFunction(...args) {
            const later = () => {
                clearTimeout(timeout);
                func(...args);
            };
            clearTimeout(timeout);
            timeout = setTimeout(later, wait);
        };
    },
    
    showToast: (message, type = 'info') => {
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        toast.innerHTML = `
            <div class="toast-content">
                <i class="bi ${type === 'success' ? 'bi-check-circle' : type === 'error' ? 'bi-exclamation-circle' : 'bi-info-circle'}"></i>
                <span>${message}</span>
            </div>
        `;
        
        document.body.appendChild(toast);
        
        setTimeout(() => {
            toast.classList.add('show');
        }, 10);
        
        setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => {
                if (toast.parentNode) {
                    toast.parentNode.removeChild(toast);
                }
            }, 300);
        }, 3000);
    }
};

// API 客户端
const API = {
    baseURL: window.location.origin,
    
    async uploadFile(file) {
        const formData = new FormData();
        formData.append('file', file);
        
        const response = await fetch(`${this.baseURL}/upload`, {
            method: 'POST',
            body: formData
        });
        
        return response.json();
    },
    
    async getTarget(index, filename) {
        const response = await fetch(`${this.baseURL}/get_target/${index}?filename=${filename}`);
        return response.json();
    },
    
    async getSpectrum(plate, mjd, fiberid) {
        const response = await fetch(`${this.baseURL}/get_spectrum?plate=${plate}&mjd=${mjd}&fiberid=${fiberid}`);
        return response.json();
    },
    
    async analyzeSpectrum(data) {
        const response = await fetch(`${this.baseURL}/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        
        return response.json();
    },
    
    async createPlot(data) {
        const response = await fetch(`${this.baseURL}/plot`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        
        return response.json();
    },
    
    async getImages(ra, dec) {
        const response = await fetch(`${this.baseURL}/get_images?ra=${ra}&dec=${dec}`);
        return response.json();
    }
};

// 光谱图管理器
const SpectrumPlotter = {
    currentPlot: null,
    
    async createPlot(spectrumData, settings) {
        const plotData = {
            wavelength: spectrumData.wavelength,
            flux: spectrumData.flux,
            spectral_lines: settings.spectralLines || [],
            show_lines: settings.showLines,
            custom_lines: settings.customLines || [],
            line_colors: settings.lineColors || {}
        };
        
        const result = await API.createPlot(plotData);
        
        if (result.success) {
            this.currentPlot = result.plot;
            return result.plot;
        }
        
        throw new Error('创建图表失败');
    },
    
    renderPlot(containerId, plotData) {
        const container = document.getElementById(containerId);
        if (!container) return;
        
        return Plotly.newPlot(container, plotData.data || plotData, plotData.layout || {}, plotData.config || {
            responsive: true,
            displayModeBar: true,
            modeBarButtonsToAdd: [
                {
                    name: '下载PNG',
                    icon: Plotly.Icons.camera,
                    click: this.downloadPlot.bind(this)
                },
                {
                    name: '全屏',
                    icon: Plotly.Icons.fullscreen,
                    click: this.toggleFullscreen.bind(this)
                }
            ]
        });
    },
    
    downloadPlot(gd) {
        Plotly.downloadImage(gd, {
            format: 'png',
            filename: 'spectrum_plot',
            width: 1200,
            height: 600
        });
    },
    
    toggleFullscreen(gd) {
        const fullscreen = gd.classList.contains('js-plotly-plot--fullscreen');
        
        if (fullscreen) {
            document.exitFullscreen();
            gd.classList.remove('js-plotly-plot--fullscreen');
        } else {
            gd.requestFullscreen();
            gd.classList.add('js-plotly-plot--fullscreen');
        }
    },
    
    updatePlot(update) {
        if (!this.currentPlot) return;
        
        Plotly.react('spectrumPlot', update.data, update.layout, update.config);
    }
};

// 数据表格管理器
const DataTable = {
    currentData: null,
    
    init(containerId) {
        this.container = document.getElementById(containerId);
        if (!this.container) return;
        
        // 初始化表格
        this.render();
        
        // 添加事件监听
        this.addEventListeners();
    },
    
    setData(data) {
        this.currentData = data;
        this.render();
    },
    
    render() {
        if (!this.currentData || !this.currentData.data) {
            this.container.innerHTML = '<p class="text-muted">暂无数据</p>';
            return;
        }
        
        const html = this.generateTableHTML();
        this.container.innerHTML = html;
    },
    
    generateTableHTML() {
        const data = this.currentData.data;
        const columns = this.currentData.columns || [];
        
        let html = `
            <table class="table table-hover table-sm">
                <thead>
                    <tr>
                        <th>#</th>
                        ${columns.filter(col => col !== '_index').map(col => 
                            `<th>${this.formatColumnName(col)}</th>`
                        ).join('')}
                    </tr>
                </thead>
                <tbody>
        `;
        
        data.forEach((row, index) => {
            html += `
                <tr data-index="${index}" class="${AppState.uiState.selectedIndices.has(index) ? 'table-active' : ''}">
                    <td>${index + 1}</td>
            `;
            
            columns.filter(col => col !== '_index').forEach(col => {
                const value = row[col];
                html += `<td>${this.formatCellValue(value, col)}</td>`;
            });
            
            html += '</tr>';
        });
        
        html += '</tbody></table>';
        return html;
    },
    
    formatColumnName(col) {
        const nameMap = {
            'ra': 'RA',
            'dec': 'Dec',
            'specobjid': 'SpecObjID',
            'subclass': '类型',
            'redshift': '红移',
            'color_ug': 'u-g颜色'
        };
        
        return nameMap[col] || col;
    },
    
    formatCellValue(value, column) {
        if (value === null || value === undefined) return '';
        
        // 数值格式化
        if (typeof value === 'number') {
            if (['ra', 'dec'].includes(column)) {
                return parseFloat(value).toFixed(4);
            }
            if (['u', 'g', 'r', 'i', 'z'].includes(column)) {
                return parseFloat(value).toFixed(2);
            }
            if (column === 'redshift') {
                return parseFloat(value).toFixed(6);
            }
            return parseFloat(value).toFixed(4);
        }
        
        return value.toString();
    },
    
    addEventListeners() {
        this.container.addEventListener('click', (e) => {
            const row = e.target.closest('tr[data-index]');
            if (row) {
                const index = parseInt(row.dataset.index);
                this.selectRow(index);
                
                // 触发目标选择事件
                const event = new CustomEvent('targetSelected', { 
                    detail: { index: index } 
                });
                document.dispatchEvent(event);
            }
        });
    },
    
    selectRow(index) {
        // 更新选中状态
        AppState.uiState.selectedIndices.clear();
        AppState.uiState.selectedIndices.add(index);
        
        // 更新UI
        this.updateRowSelection();
    },
    
    updateRowSelection() {
        const rows = this.container.querySelectorAll('tr[data-index]');
        rows.forEach(row => {
            const index = parseInt(row.dataset.index);
            if (AppState.uiState.selectedIndices.has(index)) {
                row.classList.add('table-active');
            } else {
                row.classList.remove('table-active');
            }
        });
    }
};

// 主应用控制器
const AppController = {
    async init() {
        console.log('初始化SDSS G型星光谱分析器...');
        
        // 初始化组件
        this.initComponents();
        
        // 加载设置
        this.loadSettings();
        
        // 设置事件监听
        this.setupEventListeners();
        
        // 检查URL参数
        this.checkURLParams();
        
        Utils.showToast('应用已就绪', 'success');
    },
    
    initComponents() {
        // 初始化数据表格
        DataTable.init('targetTableBody');
        
        // 初始化其他UI组件
        this.initSpectralLinesConfig();
        this.initFilterControls();
    },
    
    initSpectralLinesConfig() {
        // 加载默认谱线
        this.loadDefaultSpectralLines();
    },
    
    initFilterControls() {
        // 初始化筛选控件
        const magnitudeRange = document.getElementById('magnitudeRange');
        if (magnitudeRange) {
            magnitudeRange.addEventListener('input', Utils.debounce(() => {
                this.applyFilters();
            }, 300));
        }
    },
    
    async loadDefaultSpectralLines() {
        try {
            const response = await fetch('/plot', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ get_defaults: true })
            });
            
            const data = await response.json();
            
            if (data.spectral_lines) {
                AppState.settings.spectralLines = data.spectral_lines;
            }
            
            if (data.line_colors) {
                AppState.settings.lineColors = data.line_colors;
                this.updateLineColorsUI();
            }
        } catch (error) {
            console.error('加载默认谱线失败:', error);
        }
    },
    
    updateLineColorsUI() {
        const container = document.getElementById('lineColorsConfig');
        if (!container) return;
        
        let html = '';
        
        for (const [element, color] of Object.entries(AppState.settings.lineColors)) {
            html += `
                <div class="row align-items-center mb-2">
                    <div class="col-6">
                        <label class="form-label small mb-0">${element}</label>
                    </div>
                    <div class="col-6">
                        <input type="color" class="form-control form-control-color" 
                               data-element="${element}" value="${color}"
                               onchange="AppController.updateLineColor('${element}', this.value)">
                    </div>
                </div>
            `;
        }
        
        container.innerHTML = html;
    },
    
    updateLineColor(element, color) {
        AppState.settings.lineColors[element] = color;
        
        // 更新谱线颜色
        if (AppState.settings.spectralLines) {
            AppState.settings.spectralLines.forEach(line => {
                if (line.element === element) {
                    line.color = color;
                }
            });
        }
        
        // 重新绘制光谱
        if (AppState.currentSpectrum) {
            this.plotCurrentSpectrum();
        }
    },
    
    setupEventListeners() {
        // 文件上传
        const uploadBtn = document.getElementById('uploadBtn');
        const fileInput = document.getElementById('fileInput');
        
        if (uploadBtn && fileInput) {
            uploadBtn.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', (e) => this.handleFileUpload(e));
        }
        
        // 目标选择事件
        document.addEventListener('targetSelected', (e) => {
            this.handleTargetSelected(e.detail.index);
        });
        
        // 筛选应用
        const applyFilterBtn = document.getElementById('applyFilter');
        if (applyFilterBtn) {
            applyFilterBtn.addEventListener('click', () => this.applyFilters());
        }
        
        // 谱线显示切换
        const showLinesCheckbox = document.getElementById('showLines');
        if (showLinesCheckbox) {
            showLinesCheckbox.addEventListener('change', () => {
                AppState.settings.showLines = showLinesCheckbox.checked;
                this.plotCurrentSpectrum();
            });
        }
        
        // 自定义谱线
        const saveCustomLineBtn = document.getElementById('saveCustomLine');
        if (saveCustomLineBtn) {
            saveCustomLineBtn.addEventListener('click', () => this.addCustomLine());
        }
        
        // 导出功能
        const exportBtn = document.getElementById('exportTable');
        if (exportBtn) {
            exportBtn.addEventListener('click', () => this.exportData());
        }
        
        // 标签页切换
        document.querySelectorAll('[id$="-tab"]').forEach(tab => {
            tab.addEventListener('click', (e) => {
                e.preventDefault();
                const tabId = tab.id.replace('-tab', '');
                this.switchTab(tabId);
            });
        });
    },
    
    checkURLParams() {
        const params = new URLSearchParams(window.location.search);
        
        if (params.has('file')) {
            // 从URL加载文件
            const fileUrl = params.get('file');
            this.loadFileFromURL(fileUrl);
        }
        
        if (params.has('target')) {
            const targetIndex = parseInt(params.get('target'));
            setTimeout(() => {
                this.handleTargetSelected(targetIndex);
            }, 1000);
        }
    },
    
    async loadFileFromURL(url) {
        try {
            Utils.showToast('正在加载远程文件...', 'info');
            
            const response = await fetch(url);
            const blob = await response.blob();
            const file = new File([blob], 'remote_data.csv', { type: 'text/csv' });
            
            await this.handleFileUpload({ target: { files: [file] } });
            
            Utils.showToast('远程文件加载成功', 'success');
        } catch (error) {
            Utils.showToast(`加载失败: ${error.message}`, 'error');
        }
    },
    
    async handleFileUpload(event) {
        const file = event.target.files[0];
        if (!file) return;
        
        this.setLoading(true);
        Utils.showToast('正在上传文件...', 'info');
        
        try {
            const result = await API.uploadFile(file);
            
            if (result.success) {
                AppState.currentFile = result.data;
                
                // 更新UI
                this.updateFileInfo();
                DataTable.setData(result.data);
                
                // 更新统计信息
                this.updateStatistics();
                
                Utils.showToast(`成功上传 ${result.data.total_targets} 个目标`, 'success');
            } else {
                throw new Error(result.error);
            }
        } catch (error) {
            Utils.showToast(`上传失败: ${error.message}`, 'error');
        } finally {
            this.setLoading(false);
        }
    },
    
    updateFileInfo() {
        if (!AppState.currentFile) return;
        
        const fileInfo = document.getElementById('fileInfo');
        if (fileInfo) {
            fileInfo.innerHTML = `
                <strong>${AppState.currentFile.filename}</strong><br>
                <small>${AppState.currentFile.total_targets} 个目标</small>
            `;
        }
        
        // 更新总目标数
        const totalTargets = document.getElementById('totalTargets');
        if (totalTargets) {
            totalTargets.textContent = AppState.currentFile.total_targets;
        }
    },
    
    updateStatistics() {
        // 更新各种统计信息
        const elements = {
            'totalTargets': AppState.currentFile?.total_targets || 0,
            'analyzedTargets': 0, // 需要动态更新
            'anomalyCount': 0,    // 需要动态更新
            'bookmarkedCount': AppState.bookmarks.size
        };
        
        for (const [id, value] of Object.entries(elements)) {
            const element = document.getElementById(id);
            if (element) {
                element.textContent = value;
            }
        }
    },
    
    async handleTargetSelected(index) {
        if (!AppState.currentFile) {
            Utils.showToast('请先上传数据文件', 'warning');
            return;
        }
        
        this.setLoading(true);
        Utils.showToast(`正在加载目标 #${index + 1}...`, 'info');
        
        try {
            // 1. 获取目标基本信息
            const targetResult = await API.getTarget(index, AppState.currentFile.filename);
            
            if (!targetResult.success) {
                throw new Error(targetResult.error);
            }
            
            AppState.currentTarget = targetResult.target;
            
            // 2. 更新当前目标信息
            this.updateCurrentTargetInfo();
            
            // 3. 加载光谱
            await this.loadTargetSpectrum();
            
            // 4. 加载天文图像
            await this.loadTargetImages();
            
            // 5. 分析光谱
            await this.analyzeTargetSpectrum();
            
            Utils.showToast(`目标 #${index + 1} 加载完成`, 'success');
            
        } catch (error) {
            Utils.showToast(`加载失败: ${error.message}`, 'error');
        } finally {
            this.setLoading(false);
        }
    },
    
    updateCurrentTargetInfo() {
        if (!AppState.currentTarget) return;
        
        const infoContainer = document.getElementById('currentTargetInfo');
        if (!infoContainer) return;
        
        const target = AppState.currentTarget;
        const color = Utils.getSpectralTypeColor(target.subclass);
        
        infoContainer.innerHTML = `
            <div class="d-flex align-items-center mb-2">
                <div class="target-color" style="width: 12px; height: 12px; background-color: ${color}; border-radius: 50%; margin-right: 8px;"></div>
                <strong>目标 #${target._index || target.index + 1}</strong>
            </div>
            <div class="small">
                <div>RA: ${Utils.formatCoordinate(target.ra, 'ra')}</div>
                <div>Dec: ${Utils.formatCoordinate(target.dec, 'dec')}</div>
                <div>类型: <span style="color: ${color}">${target.subclass || '未知'}</span></div>
                <div>星等: g = ${Utils.formatNumber(target.g, 2)}</div>
            </div>
        `;
    },
    
    async loadTargetSpectrum() {
        if (!AppState.currentTarget) return;
        
        const { plate, mjd, fiberid } = AppState.currentTarget;
        
        try {
            const result = await API.getSpectrum(plate, mjd, fiberid);
            
            if (result.success) {
                AppState.currentSpectrum = result.spectrum;
                await this.plotCurrentSpectrum();
            } else {
                throw new Error(result.error);
            }
        } catch (error) {
            Utils.showToast(`光谱加载失败: ${error.message}`, 'error');
        }
    },
    
    async plotCurrentSpectrum() {
        if (!AppState.currentSpectrum) return;
        
        try {
            const plotData = await SpectrumPlotter.createPlot(
                AppState.currentSpectrum,
                AppState.settings
            );
            
            SpectrumPlotter.renderPlot('spectrumPlot', plotData);
        } catch (error) {
            Utils.showToast(`绘图失败: ${error.message}`, 'error');
        }
    },
    
    async loadTargetImages() {
        if (!AppState.currentTarget) return;
        
        const { ra, dec } = AppState.currentTarget;
        
        try {
            const result = await API.getImages(ra, dec);
            
            if (result.success) {
                this.updateAstroImages(result);
            }
        } catch (error) {
            console.error('加载天文图像失败:', error);
        }
    },
    
    updateAstroImages(imageData) {
        // 更新SDSS图像
        const sdssImg = document.getElementById('sdssImage');
        const sdssLink = document.getElementById('sdssLink');
        
        if (sdssImg && imageData.sdss_url) {
            sdssImg.src = imageData.sdss_url;
            sdssImg.alt = 'SDSS天文图像';
        }
        
        if (sdssLink && imageData.sdss_url) {
            sdssLink.href = imageData.sdss_url;
        }
        
        // 更新PanSTARRS图像
        const panstarrsImg = document.getElementById('panstarrsImage');
        const panstarrsLink = document.getElementById('panstarrsLink');
        
        if (panstarrsImg && imageData.panstarrs_url) {
            panstarrsImg.src = imageData.panstarrs_url;
            panstarrsImg.alt = 'PanSTARRS天文图像';
        }
        
        if (panstarrsLink && imageData.panstarrs_url) {
            panstarrsLink.href = imageData.panstarrs_url;
        }
    },
    
    async analyzeTargetSpectrum() {
        if (!AppState.currentSpectrum || !AppState.currentTarget) return;
        
        const analysisData = {
            wavelength: AppState.currentSpectrum.wavelength,
            flux: AppState.currentSpectrum.flux,
            target_info: AppState.currentTarget,
            all_data: AppState.currentFile?.data || []
        };
        
        try {
            const result = await API.analyzeSpectrum(analysisData);
            
            if (result.success) {
                this.displayAnalysisResults(result.parameters, result.anomalies);
            }
        } catch (error) {
            console.error('光谱分析失败:', error);
        }
    },
    
    displayAnalysisResults(parameters, anomalies) {
        // 显示物理参数
        this.displayPhysicalParameters(parameters);
        
        // 显示异常检测结果
        this.displayAnomalies(anomalies);
        
        // 更新已分析计数
        this.incrementAnalyzedCount();
    },
    
    displayPhysicalParameters(params) {
        const container = document.getElementById('physicalParameters');
        if (!container) return;
        
        let html = '<div class="row">';
        
        const paramDisplay = {
            'redshift': { label: '红移 (z)', format: (v) => Utils.formatNumber(v, 6) },
            'radial_velocity': { label: '径向速度', format: (v) => `${Utils.formatNumber(v, 1)} km/s` },
            'log_g': { label: '表面重力', format: (v) => Utils.formatNumber(v, 2) },
            'luminosity_class': { label: '光度等级', format: (v) => v },
            'fe_h': { label: '金属丰度', format: (v) => Utils.formatNumber(v, 3) },
            'teff': { label: '有效温度', format: (v) => `${Utils.formatNumber(v, 0)} K` },
            'snr': { label: '信噪比', format: (v) => Utils.formatNumber(v, 1) }
        };
        
        for (const [key, config] of Object.entries(paramDisplay)) {
            if (params[key] !== undefined) {
                const value = config.format(params[key]);
                const color = key === 'fe_h' ? (params[key] > 0 ? '#00cc66' : params[key] < 0 ? '#ff6666' : '#666666') : '';
                
                html += `
                    <div class="col-6 mb-2">
                        <div class="parameter-badge" ${color ? `style="color: ${color};"` : ''}>
                            <strong>${config.label}:</strong> ${value}
                        </div>
                    </div>
                `;
            }
        }
        
        html += '</div>';
        container.innerHTML = html;
    },
    
    displayAnomalies(anomalies) {
        const container = document.getElementById('anomalyDetection');
        if (!container) return;
        
        if (!anomalies || anomalies.length === 0) {
            container.innerHTML = '<p class="text-success"><i class="bi bi-check-circle me-1"></i>未检测到异常</p>';
            return;
        }
        
        let html = '<div class="row">';
        
        anomalies.forEach(anomaly => {
            html += `
                <div class="col-12 mb-2">
                    <div class="anomaly-badge">
                        <i class="bi bi-exclamation-triangle me-1"></i>
                        ${anomaly.message}
                    </div>
                </div>
            `;
        });
        
        html += '</div>';
        container.innerHTML = html;
        
        // 更新异常计数
        this.updateAnomalyCount(anomalies.length);
    },
    
    incrementAnalyzedCount() {
        const element = document.getElementById('analyzedTargets');
        if (element) {
            const current = parseInt(element.textContent) || 0;
            element.textContent = current + 1;
        }
    },
    
    updateAnomalyCount(count) {
        const element = document.getElementById('anomalyCount');
        if (element) {
            element.textContent = count;
        }
    },
    
    async addCustomLine() {
        const wavelength = document.getElementById('customWavelength').value;
        const label = document.getElementById('customLabel').value;
        const element = document.getElementById('customElement').value;
        const color = document.getElementById('customColor').value;
        
        if (!wavelength || !label) {
            Utils.showToast('请填写波长和标签', 'warning');
            return;
        }
        
        const customLine = {
            wavelength: parseFloat(wavelength),
            label: label,
            element: element || 'Custom',
            color: color,
            show: true
        };
        
        AppState.settings.customLines.push(customLine);
        
        // 关闭模态框
        const modal = bootstrap.Modal.getInstance(document.getElementById('addLineModal'));
        if (modal) modal.hide();
        
        // 清空表单
        ['customWavelength', 'customLabel', 'customElement'].forEach(id => {
            document.getElementById(id).value = '';
        });
        
        // 重新绘制光谱
        if (AppState.currentSpectrum) {
            await this.plotCurrentSpectrum();
        }
        
        Utils.showToast('自定义谱线已添加', 'success');
    },
    
    applyFilters() {
        // 应用筛选逻辑
        Utils.showToast('应用筛选条件...', 'info');
        
        // 这里可以实现具体的筛选逻辑
        // 例如：根据星等范围、天体类型等进行筛选
    },
    
    async exportData(format = 'csv') {
        if (!AppState.currentFile) {
            Utils.showToast('请先上传数据', 'warning');
            return;
        }
        
        try {
            const url = `${API.baseURL}/export/${format}?filename=${encodeURIComponent(AppState.currentFile.filename)}`;
            window.open(url, '_blank');
            
            Utils.showToast('正在导出数据...', 'info');
        } catch (error) {
            Utils.showToast(`导出失败: ${error.message}`, 'error');
        }
    },
    
    switchTab(tabId) {
        // 更新标签页状态
        document.querySelectorAll('[id$="-tab"]').forEach(tab => {
            tab.classList.remove('active');
        });
        
        const activeTab = document.getElementById(`${tabId}-tab`);
        if (activeTab) {
            activeTab.classList.add('active');
        }
        
        // 更新UI状态
        AppState.uiState.activeTab = tabId;
        
        // 显示对应内容
        this.showTabContent(tabId);
        
        Utils.showToast(`切换到${this.getTabName(tabId)}`, 'info');
    },
    
    getTabName(tabId) {
        const names = {
            'home': '主页',
            'upload': '数据上传',
            'analyze': '光谱分析',
            'export': '数据导出'
        };
        
        return names[tabId] || tabId;
    },
    
    showTabContent(tabId) {
        // 显示对应标签页的内容
        // 这里可以根据tabId显示不同的内容区域
    },
    
    setLoading(isLoading) {
        AppState.uiState.isLoading = isLoading;
        
        const loadingElement = document.getElementById('loading');
        const contentElement = document.getElementById('home-content');
        
        if (loadingElement) {
            loadingElement.style.display = isLoading ? 'block' : 'none';
        }
        
        if (contentElement) {
            contentElement.style.opacity = isLoading ? '0.5' : '1';
            contentElement.style.pointerEvents = isLoading ? 'none' : 'auto';
        }
    },
    
    loadSettings() {
        // 从localStorage加载设置
        try {
            const savedSettings = localStorage.getItem('sdss_gstar_settings');
            if (savedSettings) {
                const settings = JSON.parse(savedSettings);
                AppState.settings = { ...AppState.settings, ...settings };
                
                // 应用设置到UI
                this.applySettingsToUI();
                
                Utils.showToast('设置已加载', 'success');
            }
        } catch (error) {
            console.error('加载设置失败:', error);
        }
    },
    
    saveSettings() {
        // 保存设置到localStorage
        try {
            localStorage.setItem('sdss_gstar_settings', JSON.stringify(AppState.settings));
        } catch (error) {
            console.error('保存设置失败:', error);
        }
    },
    
    applySettingsToUI() {
        // 将设置应用到UI
        const showLinesCheckbox = document.getElementById('showLines');
        if (showLinesCheckbox) {
            showLinesCheckbox.checked = AppState.settings.showLines;
        }
        
        // 应用谱线颜色设置
        this.updateLineColorsUI();
    }
};

// 页面加载完成后初始化应用
document.addEventListener('DOMContentLoaded', () => {
    AppController.init();
});
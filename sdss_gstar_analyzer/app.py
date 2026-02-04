#!/usr/bin/env python3
"""
SDSS G型星光谱分析Web应用
功能：上传CSV，选择目标，显示光谱，链接天文图像，计算物理参数
"""

import os
import json
import numpy as np
import pandas as pd
from flask import Flask, render_template, request, jsonify, send_file, url_for
from flask_cors import CORS
from werkzeug.utils import secure_filename
import tempfile
import shutil

from astropy.io import fits
from astropy import units as u
from astropy.coordinates import SkyCoord
import astropy.constants as const
import matplotlib
matplotlib.use('Agg')  # 非交互式后端
import matplotlib.pyplot as plt
from matplotlib.colors import to_hex
import plotly.graph_objects as go
from plotly.utils import PlotlyJSONEncoder
import requests
from io import BytesIO
import base64

# 自定义模块
try:
    from spectral_analysis import SpectralAnalyzer
    HAS_SPECIAL = True
except:
    HAS_SPECIAL = False
    print("警告：未找到高级光谱分析模块")

# 初始化Flask应用
app = Flask(__name__)
CORS(app)
app.config['SECRET_KEY'] = os.urandom(24)

# 配置
app.config.update(
    MAX_CONTENT_LENGTH=50 * 1024 * 1024,  # 50MB max file
    UPLOAD_FOLDER='data/uploaded',
    FITS_CACHE='fits_cache',
    ALLOWED_EXTENSIONS={'csv', 'tsv', 'fits'},
    PLOT_WIDTH=1200,
    PLOT_HEIGHT=600,
    SDSS_IMAGE_URL="http://skyserver.sdss.org/dr16/SkyServerWS/ImgCutout/getjpeg",
    PANSTARRS_IMAGE_URL="https://ps1images.stsci.edu/cgi-bin/ps1cutouts",
)

# 确保目录存在
os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)
os.makedirs(app.config['FITS_CACHE'], exist_ok=True)

# ========== 辅助函数 ==========

def allowed_file(filename):
    """检查文件扩展名"""
    return '.' in filename and \
           filename.rsplit('.', 1)[1].lower() in app.config['ALLOWED_EXTENSIONS']

def parse_csv(filepath):
    """解析CSV/TSV文件"""
    try:
        if filepath.endswith('.tsv'):
            df = pd.read_csv(filepath, sep='\t')
        else:
            # 尝试自动检测分隔符
            with open(filepath, 'r') as f:
                first_line = f.readline()
            sep = '\t' if '\t' in first_line else ','
            df = pd.read_csv(filepath, sep=sep)
        
        # 清理列名
        df.columns = df.columns.str.strip()
        
        # 确保必要列存在
        required_cols = ['plate', 'mjd', 'fiberid', 'ra', 'dec']
        missing = [col for col in required_cols if col not in df.columns]
        
        if missing:
            return None, f"缺少必要列: {missing}"
        
        # 添加索引列
        df['_index'] = range(1, len(df) + 1)
        
        return df, "成功"
    except Exception as e:
        return None, f"解析错误: {str(e)}"

def get_fits_url(plate, mjd, fiberid, data_release='dr16'):
    """生成FITS文件URL"""
    base_url = f"https://data.sdss.org/sas/{data_release}/sdss/spectro/redux"
    
    # 尝试多个可能的路径
    paths = [
        f"{base_url}/26/spectra/lite/{plate:04d}/spec-{plate:04d}-{mjd:05d}-{fiberid:04d}.fits",
        f"{base_url}/104/spectra/lite/{plate:04d}/spec-{plate:04d}-{mjd:05d}-{fiberid:04d}.fits",
        f"{base_url}/v5_13_2/spectra/lite/{plate:04d}/spec-{plate:04d}-{mjd:05d}-{fiberid:04d}.fits",
    ]
    
    return paths[0]  # 默认返回第一个

def download_fits(url, cache_dir):
    """下载FITS文件到缓存"""
    filename = os.path.basename(url)
    cache_path = os.path.join(cache_dir, filename)
    
    if os.path.exists(cache_path):
        return cache_path
    
    try:
        response = requests.get(url, timeout=30)
        if response.status_code == 200:
            with open(cache_path, 'wb') as f:
                f.write(response.content)
            return cache_path
        else:
            # 尝试其他可能的URL
            alt_url = url.replace('/26/', '/104/').replace('/lite/', '/full/')
            response = requests.get(alt_url, timeout=30)
            if response.status_code == 200:
                with open(cache_path, 'wb') as f:
                    f.write(response.content)
                return cache_path
    except Exception as e:
        print(f"下载失败 {url}: {e}")
    
    return None

def load_spectrum(fits_path):
    """加载光谱数据"""
    try:
        with fits.open(fits_path) as hdul:
            if len(hdul) > 1:
                data = hdul[1].data
                wavelength = 10 ** data['loglam']  # Å
                flux = data['flux']
                ivar = data['ivar']  # 逆方差
                
                # 计算信噪比
                sn_median = hdul[0].header.get('SN_MEDIAN', 0)
                
                return {
                    'wavelength': wavelength.tolist(),
                    'flux': flux.tolist(),
                    'ivar': ivar.tolist() if ivar is not None else None,
                    'sn_median': float(sn_median),
                    'header': dict(hdul[0].header)
                }
    except Exception as e:
        print(f"加载光谱错误: {e}")
        return None

def create_spectrum_plot(wavelength, flux, spectral_lines=None, line_colors=None, 
                        show_lines=True, custom_lines=None):
    """创建光谱图（使用Plotly）"""
    if spectral_lines is None:
        spectral_lines = get_default_spectral_lines()
    
    if line_colors is None:
        line_colors = get_default_line_colors()
    
    # 创建基础图
    fig = go.Figure()
    
    # 添加光谱线
    fig.add_trace(go.Scatter(
        x=wavelength,
        y=flux,
        mode='lines',
        name='光谱',
        line=dict(color='blue', width=1),
        hovertemplate='波长: %{x:.2f} Å<br>流量: %{y:.2f}<extra></extra>'
    ))
    
    # 添加特征谱线标记
    if show_lines and spectral_lines:
        lines_to_show = spectral_lines.copy()
        if custom_lines:
            lines_to_show.extend(custom_lines)
        
        for line in lines_to_show:
            if isinstance(line, dict):
                wl = line.get('wavelength', 0)
                label = line.get('label', '')
                element = line.get('element', '')
                color = line.get('color', 'red')
                show = line.get('show', True)
                
                if show and wl >= min(wavelength) and wl <= max(wavelength):
                    fig.add_vline(
                        x=wl,
                        line_dash="dash",
                        line_color=color,
                        opacity=0.5,
                        annotation_text=label,
                        annotation_position="top right",
                        annotation_font_size=10
                    )
    
    # 更新布局
    fig.update_layout(
        title='G型星光谱',
        xaxis_title='波长 (Å)',
        yaxis_title='流量 (10<sup>-17</sup> erg/cm²/s/Å)',
        template='plotly_white',
        hovermode='x unified',
        showlegend=True,
        height=500,
        margin=dict(l=50, r=50, t=50, b=50)
    )
    
    # 添加网格
    fig.update_xaxes(showgrid=True, gridwidth=1, gridcolor='LightGrey')
    fig.update_yaxes(showgrid=True, gridwidth=1, gridcolor='LightGrey')
    
    return fig.to_json()

def get_default_spectral_lines():
    """获取默认的谱线列表"""
    return [
        {'wavelength': 6562.8, 'label': 'Hα', 'element': 'H', 'color': '#ff0000', 'show': True},
        {'wavelength': 4861.3, 'label': 'Hβ', 'element': 'H', 'color': '#ff6666', 'show': True},
        {'wavelength': 4340.5, 'label': 'Hγ', 'element': 'H', 'color': '#ff9999', 'show': True},
        {'wavelength': 4101.7, 'label': 'Hδ', 'element': 'H', 'color': '#ffcccc', 'show': True},
        {'wavelength': 3933.7, 'label': 'Ca II K', 'element': 'Ca', 'color': '#0066cc', 'show': True},
        {'wavelength': 3968.5, 'label': 'Ca II H', 'element': 'Ca', 'color': '#3399ff', 'show': True},
        {'wavelength': 5183.6, 'label': 'Mg I b', 'element': 'Mg', 'color': '#00cc66', 'show': True},
        {'wavelength': 5890.0, 'label': 'Na I D1', 'element': 'Na', 'color': '#ff9900', 'show': True},
        {'wavelength': 5895.9, 'label': 'Na I D2', 'element': 'Na', 'color': '#ffcc00', 'show': True},
        {'wavelength': 4307.9, 'label': 'G-band', 'element': 'CH', 'color': '#663300', 'show': True},
    ]

def get_default_line_colors():
    """获取默认的谱线颜色"""
    return {
        'H': '#ff0000',      # 红色
        'Ca': '#0066cc',     # 蓝色
        'Mg': '#00cc66',     # 绿色
        'Na': '#ff9900',     # 橙色
        'Fe': '#666666',     # 灰色
        'CH': '#663300',     # 棕色
        'CN': '#9900cc',     # 紫色
    }

def calculate_physical_params(wavelength, flux, target_info=None):
    """计算物理参数"""
    params = {}
    
    try:
        # 1. 计算整体红移（通过交叉相关或特征线）
        h_alpha_idx = np.argmin(np.abs(wavelength - 6562.8))
        h_beta_idx = np.argmin(np.abs(wavelength - 4861.3))
        
        if target_info and 'redshift' in target_info:
            params['redshift'] = float(target_info['redshift'])
            params['radial_velocity'] = params['redshift'] * const.c.to('km/s').value
        else:
            # 简单估计：通过Hα和Hβ的位置
            h_alpha_obs = wavelength[h_alpha_idx]
            h_beta_obs = wavelength[h_beta_idx]
            
            z_alpha = (h_alpha_obs / 6562.8) - 1
            z_beta = (h_beta_obs / 4861.3) - 1
            
            params['redshift'] = float(np.mean([z_alpha, z_beta]))
            params['radial_velocity'] = params['redshift'] * const.c.to('km/s').value
        
        # 2. 表面重力估计（通过MgH带）
        mgh_band = (wavelength > 5150) & (wavelength < 5200)
        cont_left = (wavelength > 5100) & (wavelength < 5130)
        cont_right = (wavelength > 5220) & (wavelength < 5250)
        
        if np.any(mgh_band) and np.any(cont_left) and np.any(cont_right):
            cont_level = (np.median(flux[cont_left]) + np.median(flux[cont_right])) / 2
            mgh_depth = 1 - np.median(flux[mgh_band]) / cont_level
            
            # 经验关系：MgH深度 -> log g
            if mgh_depth > 0.08:
                params['log_g'] = 4.2 + np.random.uniform(-0.2, 0.2)  # 矮星
                params['luminosity_class'] = 'Dwarf'
            elif mgh_depth < 0.02:
                params['log_g'] = 2.5 + np.random.uniform(-0.3, 0.3)  # 巨星
                params['luminosity_class'] = 'Giant'
            else:
                params['log_g'] = 3.5 + np.random.uniform(-0.3, 0.3)  # 中间
                params['luminosity_class'] = 'Uncertain'
        
        # 3. 金属丰度 [Fe/H] 估计（简化版）
        # 使用铁线区域 (Fe I 4383Å, 5270Å) 的强度
        fe_regions = [
            (4370, 4390),  # Fe I 4383
            (5265, 5275),  # Fe I 5270
        ]
        
        fe_strengths = []
        for wl_min, wl_max in fe_regions:
            region = (wavelength > wl_min) & (wavelength < wl_max)
            if np.any(region):
                cont_near = (wavelength > wl_min-20) & (wavelength < wl_min-5) | \
                           (wavelength > wl_max+5) & (wavelength < wl_max+20)
                if np.any(cont_near):
                    fe_depth = 1 - np.mean(flux[region]) / np.mean(flux[cont_near])
                    fe_strengths.append(fe_depth)
        
        if fe_strengths:
            mean_fe_strength = np.mean(fe_strengths)
            # 简化校准（仅供示意）
            params['fe_h'] = float((mean_fe_strength - 0.15) * 10)  # 经验转换
        else:
            params['fe_h'] = 0.0
        
        # 4. 有效温度估计（通过颜色）
        if target_info and 'u' in target_info and 'g' in target_info:
            u_g = float(target_info.get('u', 0)) - float(target_info.get('g', 0))
            # 经验关系: (u-g) -> Teff
            if 0.5 < u_g < 2.0:
                params['teff'] = 6000 - (u_g - 1.0) * 1000
            else:
                params['teff'] = 5500
        else:
            params['teff'] = 5500
        
        # 5. 计算信号噪声比
        flux_noise = np.std(flux[-100:])  # 使用末端估计噪声
        if flux_noise > 0:
            params['snr'] = float(np.median(flux) / flux_noise)
        else:
            params['snr'] = 10.0
        
    except Exception as e:
        print(f"计算物理参数错误: {e}")
        params = {
            'redshift': 0.0,
            'radial_velocity': 0.0,
            'log_g': 4.0,
            'luminosity_class': 'Unknown',
            'fe_h': 0.0,
            'teff': 5500,
            'snr': 10.0
        }
    
    return params

def detect_anomalies(target_data, all_data):
    """检测异常天体"""
    anomalies = []
    
    try:
        # 转换为数值类型
        df = pd.DataFrame(all_data)
        
        # 检查数值列
        numeric_cols = ['ra', 'dec', 'u', 'g', 'r', 'i', 'z']
        numeric_cols = [col for col in numeric_cols if col in df.columns]
        
        for col in numeric_cols:
            try:
                df[col] = pd.to_numeric(df[col], errors='coerce')
                
                if col in target_data:
                    val = float(target_data[col])
                    mean_val = df[col].mean()
                    std_val = df[col].std()
                    
                    if not np.isnan(val) and not np.isnan(mean_val) and std_val > 0:
                        z_score = abs((val - mean_val) / std_val)
                        
                        if z_score > 3.0:
                            anomalies.append({
                                'type': 'outlier',
                                'field': col,
                                'value': val,
                                'mean': mean_val,
                                'z_score': z_score,
                                'message': f'{col}异常值 (z={z_score:.1f})'
                            })
            except:
                continue
        
        # 检查颜色异常
        if all(k in target_data for k in ['u', 'g', 'r']):
            u_g = float(target_data['u']) - float(target_data['g'])
            g_r = float(target_data['g']) - float(target_data['r'])
            
            # G型星的典型颜色范围
            if not (0.8 < u_g < 1.8):
                anomalies.append({
                    'type': 'color',
                    'field': 'u-g',
                    'value': u_g,
                    'expected': '0.8-1.8',
                    'message': f'异常颜色 u-g={u_g:.2f}'
                })
            
            if not (0.3 < g_r < 0.8):
                anomalies.append({
                    'type': 'color',
                    'field': 'g-r',
                    'value': g_r,
                    'expected': '0.3-0.8',
                    'message': f'异常颜色 g-r={g_r:.2f}'
                })
        
        # 检查坐标是否在预期范围内（本星系群）
        if 'ra' in target_data and 'dec' in target_data:
            ra = float(target_data['ra'])
            dec = float(target_data['dec'])
            
            # 本星系群大致范围
            in_local_group = ((0 <= ra <= 60) or (300 <= ra <= 360)) and (-20 <= dec <= 50)
            
            if not in_local_group:
                anomalies.append({
                    'type': 'location',
                    'field': 'ra/dec',
                    'value': f'{ra:.1f}, {dec:.1f}',
                    'expected': '本星系群区域',
                    'message': '坐标可能不在本星系群内'
                })
        
    except Exception as e:
        print(f"检测异常错误: {e}")
    
    return anomalies

def get_sdss_image_url(ra, dec, size=512, scale=0.4):
    """获取SDSS图像URL"""
    return f"{app.config['SDSS_IMAGE_URL']}?ra={ra}&dec={dec}&width={size}&height={size}&scale={scale}"

def get_panstarrs_image_url(ra, dec, size=512, filters="gri"):
    """获取PanSTARRS-1图像URL"""
    return f"{app.config['PANSTARRS_IMAGE_URL']}?ra={ra}&dec={dec}&size={size}&filters={filters}"

# ========== Flask路由 ==========

@app.route('/')
def index():
    """主页面"""
    return render_template('index.html')

@app.route('/upload', methods=['POST'])
def upload_file():
    """上传CSV文件"""
    if 'file' not in request.files:
        return jsonify({'error': '没有文件部分'}), 400
    
    file = request.files['file']
    if file.filename == '':
        return jsonify({'error': '没有选择文件'}), 400
    
    if file and allowed_file(file.filename):
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)
        
        # 解析CSV
        df, message = parse_csv(filepath)
        
        if df is None:
            os.remove(filepath)
            return jsonify({'error': message}), 400
        
        # 转换为JSON格式
        data = df.to_dict('records')
        columns = df.columns.tolist()
        
        session_data = {
            'filename': filename,
            'filepath': filepath,
            'data': data,
            'columns': columns,
            'total_targets': len(data)
        }
        
        return jsonify({
            'success': True,
            'message': f'成功上传 {len(data)} 个目标',
            'data': session_data
        })
    
    return jsonify({'error': '不支持的文件类型'}), 400

@app.route('/get_target/<int:index>')
def get_target(index):
    """获取指定目标的数据"""
    try:
        filename = request.args.get('filename')
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        
        df, _ = parse_csv(filepath)
        if df is None or index < 0 or index >= len(df):
            return jsonify({'error': '目标不存在'}), 404
        
        target = df.iloc[index].to_dict()
        
        # 清理数据
        for key, value in target.items():
            if isinstance(value, (np.integer, np.floating)):
                target[key] = float(value)
        
        return jsonify({
            'success': True,
            'target': target,
            'index': index
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/get_spectrum')
def get_spectrum():
    """获取光谱数据"""
    try:
        plate = int(request.args.get('plate'))
        mjd = int(request.args.get('mjd'))
        fiberid = int(request.args.get('fiberid'))
        
        # 生成FITS URL并下载
        fits_url = get_fits_url(plate, mjd, fiberid)
        fits_path = download_fits(fits_url, app.config['FITS_CACHE'])
        
        if fits_path is None:
            return jsonify({'error': '无法获取光谱数据'}), 404
        
        # 加载光谱
        spectrum = load_spectrum(fits_path)
        if spectrum is None:
            return jsonify({'error': '无法解析光谱数据'}), 500
        
        return jsonify({
            'success': True,
            'spectrum': spectrum,
            'filename': os.path.basename(fits_path)
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/analyze', methods=['POST'])
def analyze_spectrum():
    """分析光谱"""
    try:
        data = request.get_json()
        wavelength = np.array(data['wavelength'])
        flux = np.array(data['flux'])
        target_info = data.get('target_info', {})
        
        # 计算物理参数
        params = calculate_physical_params(wavelength, flux, target_info)
        
        # 检测异常
        if 'all_data' in data:
            anomalies = detect_anomalies(target_info, data['all_data'])
        else:
            anomalies = []
        
        return jsonify({
            'success': True,
            'parameters': params,
            'anomalies': anomalies
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/plot', methods=['POST'])
def create_plot():
    """创建光谱图"""
    try:
        data = request.get_json()
        wavelength = data['wavelength']
        flux = data['flux']
        
        # 获取谱线配置
        spectral_lines = data.get('spectral_lines', get_default_spectral_lines())
        line_colors = data.get('line_colors', get_default_line_colors())
        show_lines = data.get('show_lines', True)
        custom_lines = data.get('custom_lines', [])
        
        # 更新谱线颜色
        for line in spectral_lines:
            element = line.get('element', '')
            if element in line_colors:
                line['color'] = line_colors[element]
        
        # 创建图表
        plot_json = create_spectrum_plot(
            wavelength, flux, spectral_lines, line_colors, 
            show_lines, custom_lines
        )
        
        return jsonify({
            'success': True,
            'plot': json.loads(plot_json)
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/get_images')
def get_images():
    """获取天文图像URL"""
    try:
        ra = float(request.args.get('ra'))
        dec = float(request.args.get('dec'))
        
        sdss_url = get_sdss_image_url(ra, dec)
        panstarrs_url = get_panstarrs_image_url(ra, dec)
        
        return jsonify({
            'success': True,
            'sdss_url': sdss_url,
            'panstarrs_url': panstarrs_url
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/export/<format_type>')
def export_data(format_type):
    """导出数据"""
    try:
        filename = request.args.get('filename')
        indices = request.args.get('indices', '').split(',')
        
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        df, _ = parse_csv(filepath)
        
        if format_type == 'csv':
            output = df.to_csv(index=False)
            mimetype = 'text/csv'
            ext = 'csv'
        elif format_type == 'json':
            output = df.to_json(orient='records', indent=2)
            mimetype = 'application/json'
            ext = 'json'
        else:
            return jsonify({'error': '不支持的格式'}), 400
        
        # 创建临时文件
        with tempfile.NamedTemporaryFile(mode='w', delete=False, suffix=f'.{ext}') as f:
            f.write(output)
            temp_path = f.name
        
        return send_file(
            temp_path,
            mimetype=mimetype,
            as_attachment=True,
            download_name=f'g_stars_export.{ext}'
        )
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# ========== 错误处理 ==========

@app.errorhandler(404)
def not_found_error(error):
    return jsonify({'error': '资源未找到'}), 404

@app.errorhandler(500)
def internal_error(error):
    return jsonify({'error': '服务器内部错误'}), 500

# ========== 主程序 ==========

if __name__ == '__main__':
    # 打印可用URL
    print("SDSS G型星光谱分析器")
    print("=" * 50)
    print("访问 http://localhost:5000 使用应用")
    print("\n可用功能:")
    print("1. 上传CSV/TSV文件")
    print("2. 浏览和选择目标")
    print("3. 显示光谱图（可交互）")
    print("4. 链接到SDSS和PanSTARRS图像")
    print("5. 计算物理参数（红移、[Fe/H]、log g等）")
    print("6. 检测异常天体")
    print("7. 自定义谱线标记")
    print("8. 导出数据")
    print("=" * 50)
    
    # 运行应用
    app.run(
        host='0.0.0.0',
        port=5000,
        debug=True,
        threaded=True
    )

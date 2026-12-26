<?php

use App\Http\Controllers\Api\AuditController;
use App\Http\Controllers\Api\AuthController;
use App\Http\Controllers\Api\CatalogController;
use App\Http\Controllers\Api\CronController;
use App\Http\Controllers\Api\CustomerController;
use App\Http\Controllers\Api\DailyReportController;
use App\Http\Controllers\Api\NotificationController;
use App\Http\Controllers\Api\PermissionController;
use App\Http\Controllers\Api\ReturnController;
use App\Http\Controllers\Api\ReturnRequestController;
use App\Http\Controllers\Api\SaleController;
use App\Http\Controllers\Api\SalesSettingsController;
use App\Http\Controllers\Api\StockController;
use App\Http\Controllers\Api\StoreController;
use App\Http\Controllers\Api\DistributorController;
use App\Http\Controllers\Api\SystemController;
use App\Http\Controllers\Api\TransferController;
use App\Http\Controllers\Api\UserController;
use App\Http\Controllers\Api\WhatsAppController;
use Illuminate\Support\Facades\Route;

/*
| API de MM Cosmétiques Stock Pro — préfixe /api.
| Contrat identique à frontend/src/data/laravelApi.ts.
*/

Route::get('/health', fn () => ['status' => 'ok', 'app' => config('app.name')]);

// Tâche planifiée appelée par URL (bilan de fin de journée), protégée par MM_CRON_KEY
Route::get('/cron/daily-summary', [CronController::class, 'dailySummary'])->middleware('throttle:5,1');

// Accès public, limité contre les tentatives répétées
Route::middleware('throttle:10,1')->group(function () {
    Route::post('/auth/login', [AuthController::class, 'login']);
    Route::post('/auth/forgot-password', [AuthController::class, 'forgotPassword']);
    Route::post('/auth/reset-password', [AuthController::class, 'resetPassword']);
});

Route::middleware(['auth:sanctum', 'active'])->group(function () {
    Route::get('/auth/me', [AuthController::class, 'me']);
    Route::post('/auth/logout', [AuthController::class, 'logout']);
    Route::put('/auth/password', [AuthController::class, 'updatePassword']);
    Route::put('/auth/profile', [AuthController::class, 'updateProfile']);
    Route::post('/auth/verify-supervisor', [AuthController::class, 'verifySupervisor'])->middleware('throttle:10,1');

    Route::get('/stores', [StoreController::class, 'index']);
    Route::post('/stores', [StoreController::class, 'store']);
    Route::put('/stores/{id}', [StoreController::class, 'update']);
    Route::delete('/stores/{id}', [StoreController::class, 'destroy']);
    Route::put('/stores/{id}/payment-exclusions', [SalesSettingsController::class, 'updateExclusions']);

    Route::get('/sales-settings', [SalesSettingsController::class, 'show']);
    Route::put('/sales-settings', [SalesSettingsController::class, 'update']);
    Route::post('/payment-providers', [SalesSettingsController::class, 'storeProvider']);
    Route::put('/payment-providers/{code}', [SalesSettingsController::class, 'updateProvider']);

    Route::get('/users', [UserController::class, 'index']);
    Route::post('/users', [UserController::class, 'store']);
    Route::put('/users/{id}', [UserController::class, 'update']);
    Route::patch('/users/{id}/active', [UserController::class, 'setActive']);
    Route::delete('/users/{id}', [UserController::class, 'destroy']);
    Route::put('/users/{id}/permissions', [PermissionController::class, 'updateUser']);

    Route::get('/permissions', [PermissionController::class, 'index']);
    Route::get('/whatsapp/status', [WhatsAppController::class, 'status']);
    Route::post('/whatsapp/test', [WhatsAppController::class, 'test'])->middleware('throttle:5,1');
    Route::put('/roles/{role}/permissions', [PermissionController::class, 'updateRole']);
    Route::post('/roles/{role}/permissions/reset', [PermissionController::class, 'resetRole']);

    Route::get('/categories', [CatalogController::class, 'categories']);
    Route::post('/categories', [CatalogController::class, 'saveCategory']);
    Route::put('/categories/{id}', [CatalogController::class, 'saveCategory']);
    Route::delete('/categories/{id}', [CatalogController::class, 'deleteCategory']);
    Route::get('/distributors', [DistributorController::class, 'index']);
    Route::post('/distributors', [DistributorController::class, 'save']);
    Route::get('/distributors/{id}', [DistributorController::class, 'show']);
    Route::put('/distributors/{id}', [DistributorController::class, 'save']);
    Route::delete('/distributors/{id}', [DistributorController::class, 'destroy']);
    Route::post('/distributors/{id}/consign', [DistributorController::class, 'consign']);
    Route::post('/distributors/{id}/returns', [DistributorController::class, 'returns']);
    Route::post('/distributors/{id}/settlements', [DistributorController::class, 'settle']);
    Route::post('/distributor-operations/{id}/cancel', [DistributorController::class, 'cancel']);
    Route::get('/suppliers', [CatalogController::class, 'suppliers']);
    Route::post('/suppliers', [CatalogController::class, 'saveSupplier']);
    Route::put('/suppliers/{id}', [CatalogController::class, 'saveSupplier']);
    Route::delete('/suppliers/{id}', [CatalogController::class, 'deleteSupplier']);
    Route::get('/products', [CatalogController::class, 'products']);
    Route::post('/products/image', [CatalogController::class, 'uploadImage']);
    Route::post('/products', [CatalogController::class, 'saveProduct']);
    Route::put('/products/{id}', [CatalogController::class, 'saveProduct']);
    Route::delete('/products/{id}', [CatalogController::class, 'deleteProduct']);
    Route::delete('/products/{id}/purge', [CatalogController::class, 'purgeProduct']);

    Route::get('/inventory', [StockController::class, 'inventory']);
    Route::patch('/inventory/min-level', [StockController::class, 'setMinLevel']);
    Route::get('/movements', [StockController::class, 'movements']);
    Route::get('/stock-events', [StockController::class, 'events']);
    Route::post('/system/reset', [SystemController::class, 'reset']);
    Route::post('/stock/entries', [StockController::class, 'entry']);
    Route::post('/stock/adjustments', [StockController::class, 'adjust']);
    Route::post('/stock/entries/{id}/correct', [StockController::class, 'correctEntry']);

    Route::get('/transfers', [TransferController::class, 'index']);
    Route::post('/transfers', [TransferController::class, 'store']);
    Route::post('/transfers/{id}/receive', [TransferController::class, 'receive']);
    Route::post('/transfers/{id}/cancel', [TransferController::class, 'cancel']);
    Route::put('/transfers/{id}', [TransferController::class, 'update']);
    Route::post('/transfers/{id}/correct', [TransferController::class, 'correct']);

    Route::get('/customers/lookup', [CustomerController::class, 'lookup']);
    Route::get('/customers/top', [CustomerController::class, 'top']);
    Route::get('/customers/to-call', [CustomerController::class, 'toCall']);
    Route::get('/customers', [CustomerController::class, 'index']);
    Route::post('/customers', [CustomerController::class, 'store']);
    Route::get('/customers/{id}', [CustomerController::class, 'show']);
    Route::put('/customers/{id}', [CustomerController::class, 'update']);
    Route::post('/customers/{id}/points', [CustomerController::class, 'adjustPoints']);
    Route::post('/customers/{id}/erase', [CustomerController::class, 'erase']);
    Route::post('/customers/{id}/allow-contact', [CustomerController::class, 'allowContact']);
    Route::post('/customers/{id}/contacts', [CustomerController::class, 'addContact']);
    Route::get('/sales', [SaleController::class, 'index']);
    Route::get('/sales/review-count', [SaleController::class, 'reviewCount']);
    Route::get('/sales/lookup', [SaleController::class, 'lookup']);
    Route::post('/sales/validate', [SaleController::class, 'validateMany']);
    Route::post('/sales/{id}/flag', [SaleController::class, 'flag']);
    Route::post('/sales', [SaleController::class, 'store']);
    Route::post('/sales/{id}/returns', [ReturnController::class, 'store']);
    Route::get('/returns', [ReturnController::class, 'index']);
    Route::get('/return-requests', [ReturnRequestController::class, 'index']);
    Route::post('/return-requests/{id}/approve', [ReturnRequestController::class, 'approve']);
    Route::post('/return-requests/{id}/reject', [ReturnRequestController::class, 'reject']);
    Route::post('/return-requests/{id}/cancel', [ReturnRequestController::class, 'cancel']);

    Route::get('/daily-reports', [DailyReportController::class, 'index']);
    Route::get('/daily-reports/theoretical', [DailyReportController::class, 'theoretical']);
    Route::post('/daily-reports', [DailyReportController::class, 'save']);
    Route::post('/daily-reports/{id}/submit', [DailyReportController::class, 'submit']);
    Route::post('/daily-reports/{id}/validate', [DailyReportController::class, 'validateReport']);
    Route::post('/daily-reports/{id}/reject', [DailyReportController::class, 'reject']);

    Route::get('/notifications', [NotificationController::class, 'index']);
    Route::post('/notifications/read-all', [NotificationController::class, 'markAllRead']);
    Route::post('/notifications/{id}/read', [NotificationController::class, 'markRead']);

    Route::get('/audit-logs', [AuditController::class, 'index']);
});

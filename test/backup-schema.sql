-- Test copy of the website (iRestora PLUS, MariaDB 10.6) tables the backup writes to.
-- Columns as in the live database dump of 2026-11-26; keys added (the dump lost its ALTER TABLE part).
CREATE TABLE `tbl_customers` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `name` varchar(50) DEFAULT NULL, `phone` varchar(50) DEFAULT NULL, `email` varchar(100) DEFAULT NULL, `address` varchar(300) DEFAULT NULL,
  `password` varchar(100) DEFAULT NULL, `gst_number` varchar(50) DEFAULT NULL, `pre_or_post_payment` varchar(20) DEFAULT 'Post Payment', `area_id` int(11) DEFAULT NULL, `user_id` int(11) DEFAULT NULL,
  `company_id` int(11) DEFAULT NULL, `del_status` varchar(10) DEFAULT 'Live', `date_of_birth` date DEFAULT NULL, `date_of_anniversary` date DEFAULT NULL, `default_discount` varchar(100) DEFAULT '0',
  `added_date` timestamp NOT NULL DEFAULT current_timestamp(), `password_online_user` varchar(250) DEFAULT NULL, `same_or_diff_state` int(11) NOT NULL DEFAULT 0, `active_code` varchar(250) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_food_menus` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `code` varchar(50) DEFAULT NULL, `name` varchar(250) DEFAULT NULL, `alternative_name` varchar(50) DEFAULT NULL, `category_id` int(11) DEFAULT NULL,
  `description` varchar(200) DEFAULT NULL, `sale_price` float DEFAULT NULL, `tax_information` text DEFAULT NULL, `tax_string` varchar(250) DEFAULT NULL, `user_id` int(11) DEFAULT NULL,
  `company_id` int(11) DEFAULT NULL, `photo` varchar(250) DEFAULT NULL, `calories` varchar(50) DEFAULT NULL, `veg_item` varchar(50) DEFAULT 'Veg No', `beverage_item` varchar(50) DEFAULT 'Beverage No',
  `bar_item` varchar(50) DEFAULT 'Bar No', `parent_id` int(11) NOT NULL DEFAULT 0, `vr_ingr` text DEFAULT NULL, `del_status` varchar(10) DEFAULT 'Live', `vr_del_details` text DEFAULT NULL,
  `sale_price_take_away` float DEFAULT NULL, `sale_price_delivery` float DEFAULT NULL, `delivery_price` text DEFAULT NULL, `total_cost` float DEFAULT NULL, `loyalty_point` float DEFAULT 0,
  `product_type` int(11) NOT NULL DEFAULT 1, `purchase_price` float DEFAULT NULL, `alert_quantity` float DEFAULT NULL, `ing_category_id` int(11) DEFAULT NULL, `combo_ids` varchar(50) DEFAULT NULL,
  `is_variation` int(11) NOT NULL DEFAULT 0, `show_online` varchar(15) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_food_menus_ingredients` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `ingredient_id` int(11), `consumption` float, `food_menu_id` int(11), `cost` float, `del_status` varchar(10) DEFAULT 'Live');

CREATE TABLE `tbl_kitchen_sales` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `customer_id` varchar(50) DEFAULT NULL, `sale_no` varchar(500) NOT NULL DEFAULT '000000', `total_items` int(11) DEFAULT NULL, `sub_total` float DEFAULT NULL,
  `paid_amount` double DEFAULT NULL, `due_amount` float DEFAULT NULL, `vat` float DEFAULT NULL, `total_payable` float DEFAULT NULL, `close_time` time NOT NULL, `table_id` int(11) DEFAULT NULL,
  `total_item_discount_amount` float NOT NULL, `sub_total_with_discount` float NOT NULL, `sub_total_discount_amount` float NOT NULL, `total_discount_amount` float NOT NULL, `charge_type` varchar(30) DEFAULT NULL,
  `delivery_charge` varchar(100) DEFAULT NULL, `tips_amount` varchar(100) DEFAULT NULL, `sub_total_discount_value` varchar(10) NOT NULL, `sub_total_discount_type` varchar(20) NOT NULL, `sale_date` varchar(20) NOT NULL,
  `date_time` timestamp NOT NULL DEFAULT current_timestamp(), `order_time` time NOT NULL, `modified` enum('Yes','No') NOT NULL DEFAULT 'No', `user_id` int(11) DEFAULT NULL, `waiter_id` int(11) NOT NULL DEFAULT 0,
  `outlet_id` int(11) DEFAULT NULL, `company_id` int(11) DEFAULT NULL, `order_status` tinyint(1) NOT NULL, `order_type` tinyint(1) NOT NULL, `del_status` varchar(50) DEFAULT 'Live', `counter_id` int(11) NOT NULL DEFAULT 0,
  `sale_vat_objects` text DEFAULT NULL, `random_code` varchar(50) DEFAULT NULL, `orders_table_text` varchar(250) DEFAULT NULL, `self_order_content` text DEFAULT NULL, `token_number` varchar(50) DEFAULT NULL,
  `is_invoice` int(11) NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE `tbl_kitchen_sales_details` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `food_menu_id` int(11), `menu_name` varchar(250), `qty` int(11), `tmp_qty` int(11), `menu_price_without_discount` float NOT NULL, `menu_price_with_discount` float NOT NULL,
  `menu_unit_price` float NOT NULL, `menu_vat_percentage` float NOT NULL, `menu_taxes` text, `menu_discount_value` varchar(20), `discount_type` varchar(20) NOT NULL, `menu_note` varchar(150), `discount_amount` double,
  `item_type` varchar(50), `cooking_status` varchar(30), `previous_id` bigint(20) NOT NULL, `sales_id` int(11), `order_status` tinyint(1) NOT NULL, `user_id` int(11), `outlet_id` int(11), `is_free_item` int(11) NOT NULL DEFAULT 0,
  `del_status` varchar(50) DEFAULT 'Live'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE `tbl_kitchen_sales_details_modifiers` (`id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `modifier_id` int(11) NOT NULL, `modifier_price` float NOT NULL, `food_menu_id` int(11) NOT NULL, `sales_id` int(11) NOT NULL,
  `sales_details_id` int(11) NOT NULL, `user_id` int(11) NOT NULL, `outlet_id` int(11) NOT NULL, `customer_id` int(11) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE `tbl_food_menu_categories` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `category_name` varchar(50), `del_status` varchar(10) DEFAULT 'Live');
CREATE TABLE `tbl_modifiers` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `name` varchar(50), `price` float, `del_status` varchar(10) DEFAULT 'Live');
CREATE TABLE `tbl_register` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `opening_balance` float DEFAULT NULL, `opening_details` text DEFAULT NULL, `closing_balance` float DEFAULT NULL, `opening_balance_date_time` varchar(50) DEFAULT NULL,
  `closing_balance_date_time` varchar(50) DEFAULT NULL, `sale_paid_amount` float DEFAULT NULL, `refund_amount` float DEFAULT NULL, `customer_due_receive` float DEFAULT NULL, `payment_methods_sale` text DEFAULT NULL,
  `register_status` tinyint(1) NOT NULL DEFAULT 1, `others_currency` text DEFAULT NULL, `total_purchase` float DEFAULT NULL, `total_due_payment` float DEFAULT NULL, `total_expense` float DEFAULT NULL,
  `user_id` int(11) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL, `company_id` int(11) DEFAULT NULL, `counter_id` int(11) NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE `tbl_expenses` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `date` date, `amount` float, `category_id` int(11), `note` varchar(200), `payment_id` int(11), `outlet_id` int(11), `del_status` varchar(10) DEFAULT 'Live');
CREATE TABLE `tbl_purchase` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `reference_no` varchar(50), `date` date, `grand_total` float, `paid` float, `due` float, `outlet_id` int(11), `del_status` varchar(10) DEFAULT 'Live');
CREATE TABLE `tbl_wastes` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `reference_no` varchar(50), `date` date, `total_loss` float, `note` varchar(200), `outlet_id` int(11), `del_status` varchar(10) DEFAULT 'Live');

CREATE TABLE `tbl_orders_table` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `persons` int(11) NOT NULL, `booking_time` varchar(50) NOT NULL, `sale_id` int(11) NOT NULL, `sale_no` varchar(20) NOT NULL,
  `outlet_id` int(11) NOT NULL, `table_id` int(11) NOT NULL, `del_status` varchar(20) NOT NULL DEFAULT 'Live'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_payment_methods` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `name` varchar(50) NOT NULL, `description` varchar(50) NOT NULL, `user_id` int(11) NOT NULL, `company_id` int(11) NOT NULL,
  `order_by` int(11) DEFAULT NULL, `personalinformation` text DEFAULT NULL, `del_status` varchar(10) NOT NULL DEFAULT 'Live'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sales` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `customer_id` varchar(50) DEFAULT NULL, `sale_no` varchar(500) DEFAULT NULL, `total_items` int(11) DEFAULT NULL, `sub_total` float DEFAULT NULL,
  `paid_amount` double DEFAULT NULL, `due_amount` float DEFAULT NULL, `disc` varchar(50) DEFAULT NULL, `disc_actual` float DEFAULT NULL, `vat` float DEFAULT NULL, `total_payable` float DEFAULT NULL,
  `payment_method_id` int(11) DEFAULT NULL, `close_time` time NOT NULL, `table_id` int(11) DEFAULT NULL, `total_item_discount_amount` float NOT NULL, `sub_total_with_discount` float NOT NULL,
  `sub_total_discount_amount` float NOT NULL, `total_discount_amount` float NOT NULL, `charge_type` varchar(30) DEFAULT NULL, `delivery_charge` varchar(100) DEFAULT NULL, `tips_amount` varchar(100) DEFAULT NULL,
  `tips_amount_actual_charge` float DEFAULT NULL, `delivery_charge_actual_charge` float DEFAULT NULL, `sub_total_discount_value` varchar(10) NOT NULL, `sub_total_discount_type` varchar(20) NOT NULL,
  `sale_date` varchar(20) NOT NULL, `date_time` timestamp NOT NULL DEFAULT current_timestamp(), `order_time` time NOT NULL, `cooking_start_time` varchar(50) DEFAULT NULL, `cooking_done_time` varchar(50) DEFAULT NULL,
  `modified` enum('Yes','No') NOT NULL DEFAULT 'No', `user_id` int(11) DEFAULT NULL, `waiter_id` int(11) NOT NULL DEFAULT 0, `outlet_id` int(11) DEFAULT NULL, `company_id` int(11) DEFAULT NULL,
  `order_status` tinyint(1) NOT NULL, `order_type` tinyint(1) NOT NULL, `del_status` varchar(50) DEFAULT 'Live', `zatca_value` text DEFAULT NULL, `counter_id` int(11) NOT NULL DEFAULT 0,
  `given_amount` float DEFAULT NULL, `change_amount` float DEFAULT NULL, `sale_vat_objects` text DEFAULT NULL, `future_sale_status` int(11) NOT NULL DEFAULT 1, `random_code` varchar(50) DEFAULT NULL,
  `is_kitchen_bell` int(11) DEFAULT 1, `is_self_order` int(11) NOT NULL DEFAULT 0, `self_order_ran_code` varchar(20) DEFAULT NULL, `self_order_status` varchar(20) NOT NULL DEFAULT 'Pending',
  `del_address` varchar(250) DEFAULT NULL, `delivery_partner_id` int(11) DEFAULT NULL, `rounding_amount_hidden` float DEFAULT NULL, `status` varchar(30) NOT NULL DEFAULT 'Pending',
  `previous_due_tmp` float DEFAULT NULL, `used_loyalty_point` int(11) DEFAULT NULL, `split_sale_id` int(11) DEFAULT NULL, `orders_table_text` varchar(250) DEFAULT NULL, `refund_date_time` varchar(50) DEFAULT NULL,
  `refund_payment_id` int(11) NOT NULL DEFAULT 0, `total_refund` float DEFAULT NULL, `refund_content` text DEFAULT NULL, `token_number` varchar(50) DEFAULT NULL, `self_order_content` text DEFAULT NULL,
  `paid_date_time` varchar(20) DEFAULT NULL, `is_invoice` int(11) NOT NULL DEFAULT 1, `zatca_status` varchar(50) DEFAULT NULL, `zatca_response` longtext DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sale_consumptions` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `sale_id` int(11) DEFAULT NULL, `order_status` tinyint(1) NOT NULL, `user_id` int(11) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL, `del_status` varchar(50) DEFAULT 'Live'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sale_consumptions_of_menus` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `ingredient_id` int(11) DEFAULT NULL, `consumption` float DEFAULT NULL, `sale_consumption_id` int(11) DEFAULT NULL, `sales_id` int(11) NOT NULL,
  `order_status` tinyint(1) NOT NULL, `food_menu_id` int(11) NOT NULL, `user_id` int(11) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL, `del_status` varchar(50) DEFAULT 'Live', `cost` float DEFAULT NULL,
  `status` int(11) NOT NULL DEFAULT 1, `production_id` int(11) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sale_consumptions_of_modifiers_of_menus` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `ingredient_id` int(11) DEFAULT NULL, `consumption` float DEFAULT NULL, `sale_consumption_id` int(11) DEFAULT NULL, `sales_id` int(11) NOT NULL,
  `order_status` tinyint(1) NOT NULL, `food_menu_id` int(11) NOT NULL, `user_id` int(11) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL, `del_status` varchar(50) DEFAULT 'Live', `cost` float DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sale_payments` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `payment_id` int(11) DEFAULT NULL, `currency_type` int(11) DEFAULT NULL, `loyalty_rate` float DEFAULT NULL, `multi_currency` varchar(10) DEFAULT NULL,
  `multi_currency_rate` float DEFAULT NULL, `amount` float DEFAULT NULL, `usage_point` float DEFAULT NULL, `sale_id` int(11) DEFAULT NULL, `date_time` timestamp NULL DEFAULT NULL,
  `del_status` varchar(20) NOT NULL DEFAULT 'Live', `counter_id` int(11) NOT NULL DEFAULT 0, `user_id` int(11) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL, `payment_name` varchar(100) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sales_details` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `food_menu_id` int(11) DEFAULT NULL, `menu_name` varchar(250) DEFAULT NULL, `qty` int(11) DEFAULT NULL, `tmp_qty` int(11) DEFAULT NULL,
  `menu_price_without_discount` float NOT NULL, `menu_price_with_discount` float NOT NULL, `menu_unit_price` float NOT NULL, `menu_vat_percentage` float NOT NULL, `menu_taxes` text DEFAULT NULL,
  `menu_discount_value` varchar(20) DEFAULT NULL, `discount_type` varchar(20) NOT NULL, `menu_note` varchar(150) DEFAULT NULL, `menu_combo_items` text DEFAULT NULL, `discount_amount` double DEFAULT NULL,
  `item_type` varchar(50) DEFAULT NULL, `cooking_status` varchar(30) DEFAULT NULL, `cooking_start_time` varchar(30) DEFAULT '', `cooking_done_time` varchar(30) DEFAULT '', `previous_id` bigint(20) NOT NULL,
  `loyalty_point_earn` float DEFAULT 0, `sales_id` int(11) DEFAULT NULL, `order_status` tinyint(1) NOT NULL, `user_id` int(11) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL,
  `is_free_item` int(11) NOT NULL DEFAULT 0, `del_status` varchar(50) DEFAULT 'Live', `discount_reason` varchar(250) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_sales_details_modifiers` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT PRIMARY KEY, `modifier_id` int(11) NOT NULL, `modifier_price` float NOT NULL, `food_menu_id` int(11) NOT NULL, `sales_id` int(11) NOT NULL, `order_status` tinyint(1) NOT NULL,
  `sales_details_id` int(11) NOT NULL, `menu_vat_percentage` float DEFAULT NULL, `menu_taxes` text DEFAULT NULL, `user_id` int(11) NOT NULL, `outlet_id` int(11) NOT NULL, `customer_id` int(11) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `tbl_users` (
  `id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `full_name` varchar(25) NOT NULL, `phone` varchar(50) NOT NULL, `email_address` varchar(50) NOT NULL, `password` varchar(50) NOT NULL,
  `designation` varchar(100) DEFAULT NULL, `role` varchar(25) DEFAULT NULL, `outlet_id` int(11) DEFAULT NULL, `company_id` int(11) DEFAULT NULL, `role_id` int(11) DEFAULT NULL, `del_status` varchar(10) DEFAULT 'Live'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE `tbl_access` (`id` int(11) NOT NULL PRIMARY KEY, `module_name` varchar(100) DEFAULT NULL, `function_name` varchar(100) DEFAULT NULL, `label_name` varchar(100) DEFAULT NULL, `parent_id` int(11) NOT NULL DEFAULT 0, `main_module_id` int(11) DEFAULT NULL, `del_status` varchar(15) DEFAULT 'Live');
CREATE TABLE `tbl_role_access` (`id` int(11) NOT NULL AUTO_INCREMENT PRIMARY KEY, `role_id` int(11) DEFAULT NULL, `access_parent_id` int(11) DEFAULT NULL, `access_child_id` int(11) DEFAULT NULL, `del_status` varchar(20) DEFAULT 'Live');

INSERT INTO tbl_food_menus (id, name, parent_id, product_type, bar_item) VALUES (10, 'Burger', 0, 1, 'Bar No'), (11, 'Fries', 0, 1, 'Bar No'), (20, 'Mojito', 0, 2, 'Bar Yes'), (21, 'Large', 20, 1, 'Bar Yes'), (30, 'Soda', 0, 1, 'Bar Yes');
INSERT INTO tbl_food_menus_ingredients (ingredient_id, consumption, food_menu_id, cost) VALUES (1, 0.2, 10, 500), (2, 1, 10, 300);
INSERT INTO tbl_payment_methods (id, name, description, user_id, company_id) VALUES (1, 'Cash', '', 1, 1), (2, 'Mobile Money', '', 1, 1);
INSERT INTO tbl_food_menu_categories (id, category_name) VALUES (1, 'Food'), (2, 'Drinks');
UPDATE tbl_food_menus SET category_id = CASE WHEN id IN (10, 11) THEN 1 ELSE 2 END;
INSERT INTO tbl_users (id, full_name, phone, email_address, password, designation, role) VALUES (1, 'Admin User', '', '', '', 'Admin', 'Admin'), (5, 'Cashier Jane', '', '', '', 'Cashier', 'User');
INSERT INTO tbl_register (opening_balance, opening_balance_date_time, register_status, user_id, outlet_id) VALUES (0, '2020-01-01 00:00:00', 1, 1, 1);
INSERT INTO tbl_expenses (date, amount, note, outlet_id) VALUES (CURDATE(), 2500, 'Gas', 1);
INSERT INTO tbl_purchase (reference_no, date, grand_total, paid, due, outlet_id) VALUES ('P-1', CURDATE(), 9000, 6000, 3000, 1);
INSERT INTO tbl_wastes (reference_no, date, total_loss, note, outlet_id) VALUES ('W-1', CURDATE(), 700, 'Spilled milk', 1);
INSERT INTO tbl_access (id, function_name, label_name, parent_id) VALUES (73, 'pos', 'POS', 0), (74, 'pos_1', 'place_order', 73), (77, 'pos_4', 'discount', 73), (84, 'pos_11', 'create_invoice', 73), (163, 'food_sale_report', 'Food sales', 0), (164, 'view', 'view', 163), (314, 'z_report', 'Z report', 0), (315, 'view', 'view', 314);
INSERT INTO tbl_role_access (role_id, access_parent_id, access_child_id) VALUES (4, 73, 74), (4, 73, 84), (4, 163, 164);
UPDATE tbl_users SET role_id=4 WHERE id=5;

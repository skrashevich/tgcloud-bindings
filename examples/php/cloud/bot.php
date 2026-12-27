<?php
function remind($input, $context)
{
    $user = $context['initData']['user']['id'];
    sdk_task_enqueue('notify', ['user' => $user], ['delay' => 60]);
    return ['queued' => true];
}

function notify($input, $context)
{
    if (($input['user'] ?? 0) <= 0) throw new Exception('Invalid recipient');
    sdk_api('sendMessage', ['chat_id' => $input['user'], 'text' => 'Reminder']);
}

return [];
